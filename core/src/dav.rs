mod discovery;

use crate::required;
use anyhow::{Context, Result, bail};
use reqwest::{
    Method, StatusCode, Url,
    blocking::{Client, Response},
    header,
};
use roxmltree::{Document, Node};
use serde_json::{Value, json};
use std::time::Duration;

const CAL: &str = "urn:ietf:params:xml:ns:caldav";
const CARD: &str = "urn:ietf:params:xml:ns:carddav";
const PROPERTIES: &str = r#"<d:propfind xmlns:d="DAV:" xmlns:c="urn:ietf:params:xml:ns:caldav" xmlns:a="urn:ietf:params:xml:ns:carddav"><d:prop><d:resourcetype/><d:displayname/><d:getetag/><d:current-user-principal/><c:calendar-home-set/><c:supported-calendar-component-set/><a:addressbook-home-set/></d:prop></d:propfind>"#;

fn property<'a, 'b>(node: Node<'a, 'b>, ns: &str, name: &str) -> Option<Node<'a, 'b>> {
    node.descendants().find(|n| n.has_tag_name((ns, name)))
}

fn resolve(origin: &Url, base: &Url, href: &str) -> Result<Url> {
    let url = base.join(href)?;
    if url.origin() != origin.origin() || !url.username().is_empty() || url.password().is_some() {
        bail!("DAV endpoint points to a different origin. Enter its direct HTTPS URL.");
    }
    Ok(url)
}

pub fn execute(command: &str, input: &Value) -> Result<Value> {
    if command == "dav_discover" {
        return discovery::discover(input);
    }
    let origin = Url::parse(required(input, "url")?)?;
    if origin.scheme() != "https" || !origin.username().is_empty() || origin.password().is_some() {
        bail!("Enter an HTTPS DAV URL without embedded credentials.");
    }
    let client = Client::builder()
        .timeout(Duration::from_secs(18))
        .redirect(reqwest::redirect::Policy::none())
        .build()?;
    let request = |method: &str, url: Url| -> Result<reqwest::blocking::RequestBuilder> {
        Ok(client
            .request(Method::from_bytes(method.as_bytes())?, url)
            .basic_auth(
                required(input, "username")?,
                Some(required(input, "password")?),
            ))
    };
    let check = |response: Response| -> Result<Response> {
        if !response.status().is_success() {
            bail!("DAV server returned HTTP {}.", response.status().as_u16());
        }
        Ok(response)
    };
    let propfind = |url: &Url, depth: &str| -> Result<(Url, String)> {
        let mut endpoint = url.clone();
        for _ in 0..5 {
            let response = request("PROPFIND", endpoint.clone())?
                .header("Depth", depth)
                .header(header::CONTENT_TYPE, "application/xml")
                .body(PROPERTIES)
                .send()?;
            if response.status().is_redirection() {
                let location = response
                    .headers()
                    .get(header::LOCATION)
                    .context("DAV redirect is missing its target")?
                    .to_str()?;
                endpoint = resolve(&origin, &endpoint, location)?;
            } else {
                return Ok((endpoint, check(response)?.text()?));
            }
        }
        bail!("Too many DAV redirects.")
    };
    let collection = input["collection"]
        .as_str()
        .map(|value| resolve(&origin, &origin, value))
        .transpose()?;
    let resource = input["resource"]
        .as_str()
        .map(|value| resolve(&origin, &origin, value))
        .transpose()?;
    match command {
        "dav_list" => Ok(json!(resources(&origin, propfind)?.collections)),
        "dav_read" => {
            let collection = collection.context("Select a DAV collection")?;
            let (collection, xml) = propfind(&collection, "1")?;
            let doc = Document::parse(&xml)?;
            let mut entries = Vec::new();
            for entry in doc
                .descendants()
                .filter(|node| node.has_tag_name(("DAV:", "response")))
            {
                if property(entry, "DAV:", "resourcetype")
                    .is_some_and(|node| node.children().any(|child| child.is_element()))
                {
                    continue;
                }
                let Some(href) = property(entry, "DAV:", "href").and_then(|node| node.text())
                else {
                    continue;
                };
                let resource = resolve(&origin, &collection, href)?;
                if resource.path().trim_end_matches('/') == collection.path().trim_end_matches('/')
                {
                    continue;
                }
                let response = request("GET", resource.clone())?.send()?;
                if response.status() == StatusCode::NOT_FOUND {
                    continue;
                }
                let response = check(response)?;
                let etag = response
                    .headers()
                    .get(header::ETAG)
                    .and_then(|v| v.to_str().ok())
                    .unwrap_or_default()
                    .to_owned();
                entries.push(json!({"url":resource.as_str(),"etag":etag,"data":response.text()?}));
            }
            Ok(json!(entries))
        }
        "dav_write" | "dav_delete" => {
            let resource = resource.context("DAV item URL is required")?;
            let etag = input["etag"].as_str().filter(|value| !value.is_empty());
            let mut outgoing = request(
                if command == "dav_delete" {
                    "DELETE"
                } else {
                    "PUT"
                },
                resource.clone(),
            )?;
            if let Some(etag) = etag {
                outgoing = outgoing.header(header::IF_MATCH, etag);
            } else if command == "dav_write" {
                outgoing = outgoing.header(header::IF_NONE_MATCH, "*");
            } else {
                bail!("Reload this collection before deleting its item.");
            }
            if command == "dav_write" {
                outgoing = outgoing
                    .header(header::CONTENT_TYPE, required(input, "contentType")?)
                    .body(required(input, "data")?.to_owned());
            }
            let response = outgoing.send()?;
            if response.status() == StatusCode::PRECONDITION_FAILED {
                bail!("This item changed on the server. Reload the collection and try again.");
            }
            let response = check(response)?;
            let etag = response
                .headers()
                .get(header::ETAG)
                .and_then(|v| v.to_str().ok())
                .unwrap_or_default();
            Ok(json!({"url":resource.as_str(),"etag":etag}))
        }
        _ => bail!("Unknown DAV operation"),
    }
}

#[derive(Default)]
struct Resources {
    collections: Vec<Value>,
    calendar: bool,
    contacts: bool,
}

fn dav_prop<'a, 'b>(entry: Node<'a, 'b>, ns: &str, name: &str) -> Option<Node<'a, 'b>> {
    entry
        .children()
        .filter(|node| node.has_tag_name(("DAV:", "propstat")))
        .filter(|node| {
            property(*node, "DAV:", "status")
                .and_then(|status| status.text())
                .and_then(|status| status.split_whitespace().nth(1))
                .is_some_and(|status| status.starts_with('2'))
        })
        .filter_map(|node| property(node, "DAV:", "prop"))
        .find_map(|node| property(node, ns, name))
}

fn responses<'a, 'b>(doc: Node<'a, 'b>) -> impl Iterator<Item = Node<'a, 'b>> {
    doc.children()
        .filter(|node| node.has_tag_name(("DAV:", "response")))
}

fn resources(
    origin: &Url,
    propfind: impl Fn(&Url, &str) -> Result<(Url, String)>,
) -> Result<Resources> {
    let (entry_url, initial) = propfind(origin, "0")?;
    let doc = Document::parse(&initial)?;
    let mut found = Resources::default();
    if !doc.root_element().has_tag_name(("DAV:", "multistatus")) {
        bail!("Server did not return a DAV multi-status response.");
    }
    let mut endpoints = vec![entry_url.clone()];
    collect_resources(origin, &entry_url, doc.root_element(), &mut found);
    add_home_sets(
        origin,
        &entry_url,
        doc.root_element(),
        &mut endpoints,
        &mut found,
    );

    let principal = responses(doc.root_element())
        .find_map(|node| dav_prop(node, "DAV:", "current-user-principal"))
        .and_then(|node| property(node, "DAV:", "href"))
        .and_then(|node| node.text())
        .and_then(|href| resolve(origin, &entry_url, href).ok());
    if let Some(principal) = principal.filter(|url| *url != entry_url) {
        if let Ok((url, xml)) = propfind(&principal, "0") {
            if let Ok(doc) = Document::parse(&xml) {
                add_home_sets(origin, &url, doc.root_element(), &mut endpoints, &mut found);
            }
        }
    }
    for endpoint in endpoints {
        if let Ok((url, xml)) = propfind(&endpoint, "1") {
            if let Ok(doc) = Document::parse(&xml) {
                collect_resources(origin, &url, doc.root_element(), &mut found);
            }
        }
    }
    Ok(found)
}

fn add_home_sets(
    origin: &Url,
    base: &Url,
    doc: Node<'_, '_>,
    endpoints: &mut Vec<Url>,
    found: &mut Resources,
) {
    for (ns, name, supported) in [
        (CAL, "calendar-home-set", &mut found.calendar),
        (CARD, "addressbook-home-set", &mut found.contacts),
    ] {
        for entry in responses(doc) {
            if let Some(home) = dav_prop(entry, ns, name)
                .and_then(|node| property(node, "DAV:", "href"))
                .and_then(|node| node.text())
                .and_then(|href| resolve(origin, base, href).ok())
            {
                *supported = true;
                if !endpoints.contains(&home) {
                    endpoints.push(home);
                }
            }
        }
    }
}

fn collect_resources(origin: &Url, base: &Url, doc: Node<'_, '_>, found: &mut Resources) {
    for entry in responses(doc) {
        let Some(href) = entry
            .children()
            .find(|node| node.has_tag_name(("DAV:", "href")))
            .and_then(|node| node.text())
        else {
            continue;
        };
        let Some(types) = dav_prop(entry, "DAV:", "resourcetype") else {
            continue;
        };
        let Ok(url) = resolve(origin, base, href) else {
            continue;
        };
        let kind = if property(types, CAL, "calendar").is_some() {
            found.calendar = true;
            "calendar"
        } else if property(types, CARD, "addressbook").is_some() {
            found.contacts = true;
            "contacts"
        } else {
            continue;
        };
        if found
            .collections
            .iter()
            .any(|item| item["url"] == url.as_str())
        {
            continue;
        }
        let components = dav_prop(entry, CAL, "supported-calendar-component-set").map(|node| {
            node.children()
                .filter_map(|child| child.attribute("name"))
                .collect::<Vec<_>>()
        });
        let name = dav_prop(entry, "DAV:", "displayname")
            .and_then(|node| node.text())
            .unwrap_or(href);
        found.collections.push(json!({
            "kind": kind, "name": name, "url": url.as_str(), "components": components
        }));
    }
}
