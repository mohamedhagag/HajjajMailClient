use anyhow::{Context, Result, bail};
use mail_auth::{AuthenticatedMessage, DkimResult, MessageAuthenticator};
use mail_parser::Message;
use reqwest::{Url, blocking::Client, redirect::Policy};
use serde::Serialize;
use std::{
    net::{IpAddr, ToSocketAddrs},
    time::Duration,
};

const ONE_CLICK: &str = "List-Unsubscribe=One-Click";

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Unsubscribe {
    links: Vec<String>,
    one_click: Option<String>,
}

fn skip_comments(mut input: &str) -> &str {
    loop {
        input = input.trim_start();
        let Some(comment) = input.strip_prefix('(') else {
            return input;
        };
        let mut depth = 1;
        let mut escaped = false;
        let Some(end) = comment.char_indices().find_map(|(index, ch)| {
            if escaped {
                escaped = false;
            } else {
                match ch {
                    '\\' => escaped = true,
                    '(' => depth += 1,
                    ')' => depth -= 1,
                    _ => {}
                }
            }
            (depth == 0).then_some(index)
        }) else {
            return "";
        };
        input = &comment[end + 1..];
    }
}

fn parse_links(mut input: &str) -> Vec<Url> {
    let mut links = Vec::new();
    if input.len() > 24 * 1024 {
        return links;
    }
    for _ in 0..8 {
        let Some((address, rest)) = skip_comments(input)
            .strip_prefix('<')
            .and_then(|next| next.split_once('>'))
        else {
            break;
        };
        let address = address.replace(['\r', '\n', '\t', ' '], "");
        if address.len() <= 4096
            && let Ok(url) = Url::parse(&address)
            && match url.scheme() {
                "http" | "https" => {
                    url.has_host() && url.username().is_empty() && url.password().is_none()
                }
                "mailto" => !url.has_host() && !url.path().is_empty(),
                _ => false,
            }
            && !links.contains(&url)
        {
            links.push(url);
        }
        let Some(next) = skip_comments(rest).strip_prefix(',') else {
            break;
        };
        input = next;
    }
    links
}

pub fn options(message: &Message<'_>) -> Option<Unsubscribe> {
    let headers = message.headers();
    let raw = |name| Some(String::from_utf8_lossy(headers.get(name)?.raw_value()));
    let links = parse_links(&raw("List-Unsubscribe")?);
    if links.is_empty() {
        return None;
    }
    let one_click = (raw("List-Unsubscribe-Post").is_some_and(|value| value.trim() == ONE_CLICK)
        && headers.all("List-Unsubscribe").count() == 1
        && headers.all("List-Unsubscribe-Post").count() == 1
        && headers.contains("DKIM-Signature"))
    .then(|| {
        links
            .iter()
            .find(|url| url.scheme() == "https" && url.domain().is_some() && url.port().is_none())
    })
    .flatten()
    .map(Url::to_string);
    Some(Unsubscribe {
        links: links.into_iter().map(String::from).collect(),
        one_click,
    })
}

fn is_public(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(ip) => !matches!(
            ip.octets(),
            [0 | 10 | 127 | 224..=255, ..]
                | [100, 64..=127, ..]
                | [169, 254, ..]
                | [172, 16..=31, ..]
                | [192, 0, 0 | 2, _]
                | [192, 88, 99, _]
                | [192, 168, ..]
                | [198, 18 | 19, ..]
                | [198, 51, 100, _]
                | [203, 0, 113, _]
        ),
        IpAddr::V6(ip) => {
            matches!(ip.segments(), [0x2000..=0x3ffe, ..])
                && !matches!(
                    ip.segments(),
                    [0x2001, 0..=0x01ff | 0x0db8, ..] | [0x2002, ..]
                )
        }
    }
}

/// Checks that the sender signed the one-click headers the person confirmed.
pub async fn verify(message: &Message<'_>, raw: &[u8], confirmed_url: &str) -> Result<()> {
    options(message)
        .and_then(|options| options.one_click)
        .filter(|url| url == confirmed_url)
        .context("The confirmed one-click unsubscribe address is unavailable.")?;
    let message = AuthenticatedMessage::parse(raw).context("Could not read the signed message.")?;
    let verifier = MessageAuthenticator::new_system_conf()
        .map_err(|_| anyhow::anyhow!("Could not initialize DNS for verification."))?;
    let signatures = tokio::time::timeout(Duration::from_secs(8), verifier.verify_dkim(&message))
        .await
        .context("Timed out while verifying the message signature.")?;
    let verified = signatures.iter().any(|result| {
        result.result() == &DkimResult::Pass
            && result.signature().is_some_and(|signature| {
                ["list-unsubscribe", "list-unsubscribe-post"]
                    .iter()
                    .all(|field| {
                        signature
                            .h
                            .iter()
                            .any(|name| name.eq_ignore_ascii_case(field))
                    })
            })
    });
    if !verified {
        bail!("The unsubscribe headers could not be verified. Choose the web or email option.");
    }
    Ok(())
}

/// Sends the one-click request. Uses a blocking client, so call it outside the async runtime.
pub fn submit(confirmed_url: &str) -> Result<()> {
    let url = Url::parse(confirmed_url)?;
    let domain = url.domain().context("Invalid unsubscribe domain.")?;
    let addresses = (domain, 443)
        .to_socket_addrs()
        .map_err(|_| anyhow::anyhow!("Could not resolve the unsubscribe server."))?
        .collect::<Vec<_>>();
    if addresses.is_empty() || !addresses.iter().all(|address| is_public(address.ip())) {
        bail!("The unsubscribe server does not have a public address.");
    }
    let response = Client::builder()
        .https_only(true)
        .no_proxy()
        .redirect(Policy::none())
        .timeout(Duration::from_secs(10))
        .resolve_to_addrs(domain, &addresses)
        .build()?
        .post(url)
        .header(
            reqwest::header::CONTENT_TYPE,
            "application/x-www-form-urlencoded",
        )
        .body(ONE_CLICK)
        .send()
        .map_err(|_| anyhow::anyhow!("Could not submit the unsubscribe request."))?;
    if !response.status().is_success() {
        bail!(
            "The unsubscribe server returned HTTP {}. Choose another option.",
            response.status().as_u16()
        );
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use mail_parser::MessageParser;

    #[test]
    fn reads_ordered_options_from_folded_headers() {
        let raw = concat!(
            "List-Unsubscribe: (comment <https://ignored.example/>)",
            " <mailto:leave@example.com?subject=leave>,\r\n",
            " <https://example.org/leave?id=a+b>, <javascript:alert(1)>\r\n",
            "List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n",
            "DKIM-Signature: v=1; h=list-unsubscribe:list-unsubscribe-post;\r\n",
            "\r\n",
        );
        let message = MessageParser::default().parse_headers(raw).unwrap();
        let options = options(&message).unwrap();
        assert_eq!(
            options.links,
            [
                "mailto:leave@example.com?subject=leave",
                "https://example.org/leave?id=a+b",
            ],
        );
        assert_eq!(
            options.one_click.as_deref(),
            Some("https://example.org/leave?id=a+b"),
        );
        assert!(
            crate::mail::block_on(verify(
                &message,
                raw.as_bytes(),
                "https://other.example/leave"
            ))
            .unwrap_err()
            .to_string()
            .contains("confirmed")
        );
    }

    #[test]
    fn preserves_manual_options_without_a_one_click_candidate() {
        let parser = MessageParser::default();
        for extra in [
            "List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n",
            "DKIM-Signature: v=1;\r\n",
            concat!(
                "DKIM-Signature: v=1;\r\n",
                "List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n",
                "List-Unsubscribe-Post: List-Unsubscribe=One-Click\r\n",
            ),
        ] {
            let raw = format!("List-Unsubscribe: <https://example.com/leave>\r\n{extra}\r\n");
            let message = parser.parse_headers(raw.as_bytes()).unwrap();
            let options = options(&message).unwrap();
            assert!(options.one_click.is_none());
            assert_eq!(options.links, ["https://example.com/leave"]);
        }
    }

    #[test]
    fn one_click_requires_public_addresses() {
        for value in [
            "127.0.0.1",
            "10.0.0.1",
            "169.254.169.254",
            "::1",
            "fc00::1",
            "::ffff:127.0.0.1",
        ] {
            assert!(!is_public(value.parse().unwrap()), "{value}");
        }
        for value in ["1.1.1.1", "2606:4700::1111"] {
            assert!(is_public(value.parse().unwrap()), "{value}");
        }
    }
}
