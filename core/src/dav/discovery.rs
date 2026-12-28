use super::{PROPERTIES, resolve, resources};
use crate::required;
use anyhow::{Context, Result, bail};
use reqwest::{Method, StatusCode, Url, blocking::Client, header};
use serde_json::{Value, json};
use std::{
    sync::Mutex,
    thread,
    time::{Duration, Instant},
};

#[derive(Default)]
struct Found {
    calendar: Option<String>,
    contacts: Option<String>,
}

struct Search<'a> {
    client: Client,
    imap: Url,
    username: &'a str,
    password: &'a str,
    deadline: Instant,
    need_calendar: bool,
    need_contacts: bool,
    found: Mutex<Found>,
}

pub(super) fn discover(input: &Value) -> Result<Value> {
    let account = &input["account"];
    let imap = host_url(required(account, "imapHost")?).context("Invalid IMAP hostname")?;
    let email = required(account, "email")?;
    let username = required(input, "username")?;
    let password = required(input, "password")?;
    let search = Search {
        client: Client::builder()
            .redirect(reqwest::redirect::Policy::none())
            .connect_timeout(Duration::from_millis(1400))
            .build()?,
        imap,
        username,
        password,
        deadline: Instant::now() + Duration::from_secs(12),
        need_calendar: input["calendar"].as_bool().unwrap_or(true),
        need_contacts: input["contacts"].as_bool().unwrap_or(true),
        found: Mutex::new(Found::default()),
    };
    let mut groups: Vec<Vec<Url>> = Vec::new();
    for record in input["records"].as_array().into_iter().flatten().take(12) {
        let Some(mut url) = record["host"].as_str().and_then(host_url) else {
            continue;
        };
        let Some(port) = record["port"]
            .as_u64()
            .and_then(|value| u16::try_from(value).ok())
            .filter(|port| *port > 0)
        else {
            continue;
        };
        let Some(path) = record["path"]
            .as_str()
            .filter(|path| path.starts_with('/') && !path.starts_with("//"))
        else {
            continue;
        };
        if url.set_port(Some(port)).is_ok() && search.allowed(&url) {
            url.set_path(path);
            add_candidate(&mut groups, url);
        }
    }

    let mut hosts = vec![search.imap.clone()];
    let mailbox_host = email.rsplit_once('@').and_then(|(_, host)| host_url(host));
    let smtp = account["smtpHost"].as_str().and_then(host_url);
    for host in [mailbox_host, smtp].into_iter().flatten() {
        if search.allowed(&host) && !hosts.contains(&host) {
            hosts.push(host);
        }
    }
    let explicit_hosts = hosts.len();
    if let Some(domain) = search.imap.domain().and_then(psl::domain_str) {
        for prefix in [
            "mail", "webmail", "sogo", "zimbra", "dav", "caldav", "carddav", "cloud", "calendar",
            "contacts",
        ] {
            if let Some(url) = host_url(&format!("{prefix}.{domain}"))
                && !hosts.contains(&url)
            {
                hosts.push(url);
            }
        }
    }

    for (index, origin) in hosts.iter().enumerate() {
        // Hosts for a single service, such as Zoho's, only need their own address checked.
        let single = origin.domain().and_then(|domain| {
            if domain.starts_with("calendar.") {
                Some((search.need_calendar, "caldav"))
            } else if domain.starts_with("contacts.") {
                Some((search.need_contacts, "carddav"))
            } else {
                None
            }
        });
        if let Some((required, service)) = single.filter(|_| index >= explicit_hosts) {
            if required {
                add_candidate(
                    &mut groups,
                    origin.join(&format!("/.well-known/{service}"))?,
                );
                add_candidate(&mut groups, origin.join(&format!("/{service}/"))?);
            }
            continue;
        }
        let well_known = [
            (search.need_calendar, "/.well-known/caldav"),
            (search.need_contacts, "/.well-known/carddav"),
        ];
        for (required, path) in well_known {
            if required {
                add_candidate(&mut groups, origin.join(path)?);
            }
        }
        let mut identities = vec![username, email];
        if let Some((local, _)) = email.split_once('@') {
            identities.push(local);
        }
        for product in ["/SOGo/dav/", "/dav/"] {
            for identity in identities.iter().copied() {
                add_candidate(&mut groups, with_identity(origin.join(product)?, identity));
            }
            add_candidate(&mut groups, origin.join(product)?);
        }
        for path in ["/remote.php/dav/", "/webdav/", "/dav.php/", "/"] {
            add_candidate(&mut groups, origin.join(path)?);
        }
        if index < explicit_hosts {
            let mut url = origin.join("/principals/")?;
            let _ = url.set_port(Some(2080));
            add_candidate(&mut groups, with_identity(url.clone(), email));
            url.set_path("/rpc/principals/");
            add_candidate(&mut groups, with_identity(url, email));
        }
    }

    thread::scope(|scope| {
        for candidates in groups {
            let search = &search;
            scope.spawn(move || search.probe_host(candidates));
        }
    });
    let found = search.found.into_inner().unwrap();
    Ok(json!({"calDavUrl": found.calendar, "cardDavUrl": found.contacts}))
}

fn host_url(host: &str) -> Option<Url> {
    if host.is_empty()
        || host
            .chars()
            .any(|ch| ch.is_whitespace() || "/?#@\\%".contains(ch))
    {
        return None;
    }
    let hostname = host.trim_end_matches('.');
    let url = if hostname.contains(':') && !hostname.starts_with('[') {
        Url::parse(&format!("https://[{hostname}]/")).ok()?
    } else {
        Url::parse(&format!("https://{hostname}/")).ok()?
    };
    (url.port().is_none() && url.host().is_some()).then_some(url)
}

fn with_identity(mut url: Url, identity: &str) -> Url {
    url.path_segments_mut()
        .unwrap()
        .pop_if_empty()
        .push(identity)
        .push("");
    url
}

fn add_candidate(groups: &mut Vec<Vec<Url>>, url: Url) {
    if let Some(group) = groups
        .iter_mut()
        .find(|group| group[0].origin() == url.origin())
    {
        if !group.contains(&url) {
            group.push(url);
        }
    } else {
        groups.push(vec![url]);
    }
}

impl Search<'_> {
    fn allowed(&self, url: &Url) -> bool {
        if url.scheme() != "https" || !url.username().is_empty() || url.password().is_some() {
            return false;
        }
        if url.host() == self.imap.host() {
            return true;
        }
        self.imap
            .domain()
            .and_then(psl::domain_str)
            .is_some_and(|domain| url.domain().and_then(psl::domain_str) == Some(domain))
    }

    fn finished(&self) -> bool {
        let found = self.found.lock().unwrap();
        (!self.need_calendar || found.calendar.is_some())
            && (!self.need_contacts || found.contacts.is_some())
    }

    fn time_left(&self) -> Result<Duration> {
        self.deadline
            .checked_duration_since(Instant::now())
            .filter(|duration| !duration.is_zero())
            .map(|duration| duration.min(Duration::from_secs(5)))
            .context("DAV discovery timed out")
    }

    fn probe_host(&self, candidates: Vec<Url>) {
        for candidate in candidates {
            if self.finished() || self.time_left().is_err() {
                return;
            }
            let Ok(endpoint) = self.probe_public(candidate) else {
                continue;
            };
            let mut denied = false;
            let propfind = |url: &Url, depth: &str| self.authenticated(url, depth, &endpoint);
            match resources(&endpoint, propfind) {
                Ok(resources) => {
                    let mut found = self.found.lock().unwrap();
                    if self.need_calendar && resources.calendar && found.calendar.is_none() {
                        found.calendar = Some(endpoint.to_string());
                    }
                    if self.need_contacts && resources.contacts && found.contacts.is_none() {
                        found.contacts = Some(endpoint.to_string());
                    }
                }
                Err(reason) => {
                    denied = reason
                        .downcast_ref::<StatusCodeError>()
                        .is_some_and(|error| {
                            error.0 == StatusCode::UNAUTHORIZED
                                || error.0 == StatusCode::TOO_MANY_REQUESTS
                        });
                }
            }
            if denied {
                break;
            }
        }
    }

    fn probe_public(&self, mut url: Url) -> Result<Url> {
        for _ in 0..5 {
            if !self.allowed(&url) {
                bail!("DAV discovery left the mail provider’s HTTPS domain.");
            }
            let mut response = self
                .client
                .request(Method::from_bytes(b"PROPFIND")?, url.clone())
                .timeout(self.time_left()?)
                .header("Depth", "0")
                .header(header::CONTENT_TYPE, "application/xml")
                .body(PROPERTIES)
                .send()?;
            if matches!(
                response.status(),
                StatusCode::NOT_FOUND | StatusCode::METHOD_NOT_ALLOWED
            ) && url.path().starts_with("/.well-known/")
            {
                response = self
                    .client
                    .get(url.clone())
                    .timeout(self.time_left()?)
                    .send()?;
            }
            match response.status() {
                StatusCode::MULTI_STATUS | StatusCode::UNAUTHORIZED => return Ok(url),
                status if status.is_success() && response.headers().contains_key("dav") => {
                    return Ok(url);
                }
                status if status.is_redirection() => {
                    url = url.join(
                        response
                            .headers()
                            .get(header::LOCATION)
                            .context("Missing DAV redirect")?
                            .to_str()?,
                    )?;
                    url.set_fragment(None);
                }
                _ => bail!("No DAV service at this URL."),
            }
        }
        bail!("Too many DAV discovery redirects.")
    }

    fn authenticated(&self, url: &Url, depth: &str, origin: &Url) -> Result<(Url, String)> {
        let mut url = url.clone();
        for _ in 0..5 {
            let response = self
                .client
                .request(Method::from_bytes(b"PROPFIND")?, url.clone())
                .timeout(self.time_left()?)
                .basic_auth(self.username, Some(self.password))
                .header("Depth", depth)
                .header(header::CONTENT_TYPE, "application/xml")
                .body(PROPERTIES)
                .send()?;
            let status = response.status();
            if status.is_redirection() {
                let location = response
                    .headers()
                    .get(header::LOCATION)
                    .context("Missing DAV redirect")?
                    .to_str()?;
                url = resolve(origin, &url, location)?;
            } else if status.is_success() {
                return Ok((url, response.text()?));
            } else {
                return Err(StatusCodeError(status).into());
            }
        }
        bail!("Too many DAV redirects.")
    }
}

#[derive(Debug)]
struct StatusCodeError(StatusCode);
impl std::fmt::Display for StatusCodeError {
    fn fmt(&self, formatter: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(formatter, "DAV server returned HTTP {}", self.0)
    }
}
impl std::error::Error for StatusCodeError {}
