use crate::required;
use anyhow::{Context, Result, bail};
use base64::{Engine, engine::general_purpose::STANDARD};
use imap::{
    Authenticator, Client, Session,
    extensions::idle::WaitOutcome,
    types::{Flag, NameAttribute, StatusAttribute, UnsolicitedResponse},
};
use lettre::{
    Message,
    message::{Attachment, Mailbox, MultiPart, SinglePart, header::ContentType},
    transport::smtp::{
        authentication::{Credentials, Mechanism},
        client::{SmtpConnection, TlsParameters},
        extension::ClientId,
    },
};
use mail_parser::{MessageParser, MimeHeaders};
use native_tls::{TlsConnector, TlsStream};
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    net::{TcpStream, ToSocketAddrs},
    time::Duration,
};

pub fn session(account: &Value, password: &str) -> Result<Session<TlsStream<TcpStream>>> {
    let host = required(account, "imapHost")?;
    let port = port(account, "imapPort")?;
    let mut socket = None;
    for address in (host, port).to_socket_addrs()? {
        if let Ok(stream) = TcpStream::connect_timeout(&address, Duration::from_secs(8)) {
            socket = Some(stream);
            break;
        }
    }
    let socket = socket.context("Could not connect to the IMAP server")?;
    socket.set_read_timeout(Some(Duration::from_secs(15)))?;
    socket.set_write_timeout(Some(Duration::from_secs(15)))?;
    let tls = TlsConnector::new()?;
    let client = if account["imapMode"] == "starttls" {
        let mut plain = Client::new(socket);
        plain.read_greeting()?;
        plain.secure(host, &tls).context("IMAP STARTTLS failed")?
    } else {
        let stream = tls
            .connect(host, socket)
            .context("IMAP TLS connection failed")?;
        let mut client = Client::new(stream);
        client.read_greeting()?;
        client
    };
    let username = required(account, "username")?;
    if account["provider"]
        .as_str()
        .is_some_and(|provider| matches!(provider, "gmail" | "outlook"))
    {
        struct Xoauth2(String);
        impl Authenticator for Xoauth2 {
            type Response = String;
            fn process(&self, challenge: &[u8]) -> String {
                if challenge.is_empty() {
                    self.0.clone()
                } else {
                    String::new()
                }
            }
        }
        let sasl = Xoauth2(format!("user={username}\x01auth=Bearer {password}\x01\x01"));
        client
            .authenticate("XOAUTH2", &sasl)
            .map_err(|(error, _)| error)
            .context("IMAP OAuth sign-in failed")
    } else {
        client
            .login(username, password)
            .map_err(|(error, _)| error)
            .context("IMAP sign-in failed")
    }
}

pub fn watch_inbox(
    account: &Value,
    password: &str,
    mut event: impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    let mut connection = session(account, password)?;
    if !connection.capabilities()?.has_str("IDLE") {
        event("unsupported")?;
        return Ok(());
    }
    connection.examine("INBOX")?;
    loop {
        let idle = connection.idle()?;
        event("listening")?;
        if idle.wait_with_timeout(Duration::from_secs(27 * 60))? == WaitOutcome::MailboxChanged {
            event("changed")?;
        }
    }
}

fn calendar_part(message: &mail_parser::Message<'_>) -> Option<String> {
    message.parts.iter().find_map(|part| {
        let content = part.content_type()?;
        if content.ctype() != "text"
            || content.subtype() != Some("calendar")
            || part.contents().len() > 131_072
        {
            return None;
        }
        part.text_contents().map(str::to_owned)
    })
}

fn port(account: &Value, key: &str) -> Result<u16> {
    account[key]
        .as_u64()
        .and_then(|port| u16::try_from(port).ok())
        .filter(|port| *port > 0)
        .with_context(|| format!("Invalid {key}"))
}

pub fn folders(account: &Value, password: &str, check_status: bool) -> Result<Value> {
    let mut connection = session(account, password)?;
    let folders = connection.list(None, Some("*"))?;
    let mut result = Vec::new();
    for folder in folders.iter() {
        let name = folder.name();
        let attributes = folder
            .attributes()
            .iter()
            .map(|attribute| match attribute {
                NameAttribute::Custom(value) => value.to_string(),
                system => format!("{system:?}"),
            })
            .collect::<Vec<_>>();
        let selectable = !attributes.iter().any(|value| {
            let flag = value.trim_start_matches('\\');
            flag.eq_ignore_ascii_case("noselect") || flag.eq_ignore_ascii_case("nonexistent")
        });
        let mut entry = json!({ "name": name, "attributes": attributes });
        if check_status && selectable && !name.eq_ignore_ascii_case("INBOX") {
            // imap 2.x delivers solicited STATUS data via unsolicited_responses.
            match connection.status(name, "(MESSAGES UIDNEXT UIDVALIDITY UNSEEN)") {
                Ok(_) => {
                    for response in connection.unsolicited_responses.try_iter() {
                        if let UnsolicitedResponse::Status {
                            mailbox,
                            attributes,
                        } = response
                            && mailbox == name
                        {
                            entry["syncState"] = json!(folder_sync_state(&attributes));
                        }
                    }
                }
                Err(imap::Error::No(_) | imap::Error::Bad(_)) => {}
                Err(error) => return Err(error.into()),
            }
        }
        result.push(entry);
    }
    Ok(json!(result))
}

fn folder_sync_state(attributes: &[StatusAttribute]) -> Option<[u32; 4]> {
    let mut state = [None; 4];
    for attribute in attributes {
        match *attribute {
            StatusAttribute::Messages(count) => state[0] = Some(count),
            StatusAttribute::UidNext(next) => state[1] = Some(next),
            StatusAttribute::UidValidity(validity) => state[2] = Some(validity),
            StatusAttribute::Unseen(unread) => state[3] = Some(unread),
            _ => {}
        }
    }
    Some([state[0]?, state[1]?, state[2]?, state[3]?])
}

const PREVIEW_LIMIT: usize = 98_304;
const BODY_CACHE_VERSION: u8 = 1;

pub fn sync(
    account: &Value,
    password: &str,
    folder: &str,
    db: &rusqlite::Connection,
    limit: usize,
) -> Result<(u32, HashSet<u32>, Vec<Value>)> {
    let mut connection = session(account, password)?;
    let mailbox = connection.examine(folder)?;
    let validity = mailbox
        .uid_validity
        .context("Server did not send UIDVALIDITY")?;
    let uids = connection.uid_search("ALL")?;
    let mut ordered: Vec<_> = uids.iter().copied().collect();
    ordered.sort_unstable_by(|a, b| b.cmp(a));
    let mut statement =
        db.prepare("SELECT uid,data FROM messages WHERE account=?1 AND folder=?2 AND validity=?3")?;
    let mut cached: HashMap<u32, Value> = statement
        .query_map(
            rusqlite::params![required(account, "id")?, folder, validity],
            |row| Ok((row.get::<_, u32>(0)?, row.get::<_, String>(1)?)),
        )?
        .map(|row| {
            let (uid, data) = row?;
            Ok((uid, serde_json::from_str::<Value>(&data)?))
        })
        .collect::<Result<_>>()?;
    let mut messages = Vec::new();
    let mut missing = Vec::new();
    for batch in ordered[..ordered.len().min(limit)].chunks(100) {
        let set = batch
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        for item in connection.uid_fetch(set, "(UID FLAGS RFC822.SIZE)")?.iter() {
            let Some(uid) = item.uid else { continue };
            if let Some(mut message) = cached
                .remove(&uid)
                .filter(|message| message.get("html").is_some())
            {
                let seen = item.flags().contains(&Flag::Seen);
                let starred = item.flags().contains(&Flag::Flagged);
                let upgrade = message["bodyVersion"] != BODY_CACHE_VERSION;
                if upgrade {
                    message["bodyVersion"] = json!(BODY_CACHE_VERSION);
                    if item.size.is_some_and(|size| size as usize > PREVIEW_LIMIT) {
                        // Older versions cached the full plain text without its HTML alternative.
                        message["truncated"] = json!(true);
                    }
                }
                if upgrade || message["read"] != seen || message["starred"] != starred {
                    message["read"] = json!(seen);
                    message["starred"] = json!(starred);
                    messages.push(message);
                }
            } else {
                missing.push(uid);
            }
        }
    }
    // Download body previews only for messages missing from the offline cache.
    for batch in missing.chunks(20) {
        let set = batch
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        for item in connection
            .uid_fetch(
                set,
                format!("(UID FLAGS RFC822.SIZE BODY.PEEK[]<0.{PREVIEW_LIMIT}>)"),
            )?
            .iter()
        {
            let Some(uid) = item.uid else { continue };
            let Some(body) = item.body() else { continue };
            let Some(message) = MessageParser::default().parse(body) else {
                continue;
            };
            let from = message.from().and_then(|addresses| addresses.first());
            let text = message
                .body_text(0)
                .map(|text| text.into_owned())
                .unwrap_or_default();
            let preview = text
                .split_whitespace()
                .collect::<Vec<_>>()
                .join(" ")
                .chars()
                .take(180)
                .collect::<String>();
            let address = from.and_then(|item| item.address()).unwrap_or_default();
            let sender = from
                .and_then(|item| item.name())
                .filter(|name| !name.is_empty())
                .unwrap_or(address);
            let addresses = |header: Option<&mail_parser::Address>| {
                header
                    .map(|list| {
                        list.iter()
                            .filter_map(|addr| addr.address().map(str::to_owned))
                            .collect::<Vec<_>>()
                    })
                    .unwrap_or_default()
            };
            let files = message
                .attachments()
                .map(|part| part.attachment_name().unwrap_or("Attachment").to_owned())
                .collect::<Vec<_>>();
            let html = html_body(&message);
            let truncated = item.size.map_or(body.len() >= PREVIEW_LIMIT, |size| {
                size as usize > body.len()
            });
            messages.push(json!({
                "id": format!("{}:{folder}:{validity}:{uid}", required(account, "id")?),
                "uid": uid, "folder": folder, "from": sender, "address": address,
                "to": addresses(message.to()), "cc": addresses(message.cc()), "replyTo": addresses(message.reply_to()), "messageId": message.message_id(),
                "references": message.references().as_text_list().map(|values| values.iter().map(|value| value.as_ref()).collect::<Vec<_>>()).unwrap_or_default(),
                "subject": message.subject().unwrap_or("(No subject)"),
                "date": message.date().and_then(|date| chrono::DateTime::from_timestamp(date.to_timestamp(),0)).map(|date| date.to_rfc3339()).unwrap_or_default(),
                "body": text, "html": html, "preview": preview, "files": files, "calendar": calendar_part(&message),
                "unsubscribe": crate::unsubscribe::options(&message),
                "inlineImages": (!truncated).then(|| inline_images(&message, html)).flatten(),
                "bodyVersion": BODY_CACHE_VERSION,
                "truncated": truncated,
                "read": item.flags().contains(&Flag::Seen),
                "starred": item.flags().contains(&Flag::Flagged),
            }));
        }
    }
    Ok((validity, uids, messages))
}

pub fn store_flag(
    connection: &mut Session<TlsStream<TcpStream>>,
    uid: u32,
    field: &str,
    enabled: bool,
) -> Result<()> {
    let flag = match field {
        "read" => "\\Seen",
        "starred" => "\\Flagged",
        _ => bail!("Unsupported mail flag"),
    };
    let action = if enabled { "+" } else { "-" };
    connection.uid_store(uid.to_string(), format!("{action}FLAGS.SILENT ({flag})"))?;
    Ok(())
}

pub fn message_action(
    command: &str,
    account: &Value,
    password: &str,
    folder: &str,
    uid: u32,
    validity: u32,
    input: &Value,
) -> Result<Value> {
    let mut connection = session(account, password)?;
    let mailbox = if matches!(command, "unsubscribe" | "unsubscribe_headers") {
        connection.examine(folder)?
    } else {
        connection.select(folder)?
    };
    if mailbox.uid_validity != Some(validity) {
        bail!("The mailbox changed. Sync it before trying again.");
    }
    match command {
        "move" => {
            let destination = required(input, "destination")?;
            let capabilities = connection.capabilities()?;
            if capabilities.has_str("MOVE") {
                connection.uid_mv(uid.to_string(), destination)?;
            } else {
                if !capabilities.has_str("UIDPLUS") {
                    bail!("This server requires MOVE or UIDPLUS to move one message safely.");
                }
                connection.uid_copy(uid.to_string(), destination)?;
                connection.uid_store(uid.to_string(), "+FLAGS.SILENT (\\Deleted)")?;
                connection.uid_expunge(uid.to_string())?;
            }
        }
        "unsubscribe_headers" => {
            let items = connection.uid_fetch(uid.to_string(), "(BODY.PEEK[HEADER])")?;
            let header = items
                .iter()
                .next()
                .and_then(|item| item.header())
                .context("Message headers are unavailable")?;
            let message = MessageParser::default().parse_headers(header);
            return Ok(json!(
                message.as_ref().and_then(crate::unsubscribe::options)
            ));
        }
        "attachment" | "message_source" | "unsubscribe" => {
            let items =
                connection.uid_fetch(uid.to_string(), "(RFC822.SIZE BODY.PEEK[]<0.26214401>)")?;
            let item = items.iter().next().context("Message is unavailable")?;
            let body = item.body().context("Message is unavailable")?;
            if body.len() > 26_214_400 {
                bail!("This message exceeds the 25 MiB download limit.");
            }
            if command == "message_source" {
                return Ok(json!(String::from_utf8_lossy(body)));
            }
            let message = MessageParser::default()
                .parse(body)
                .context("Message could not be decoded")?;
            if command == "unsubscribe" {
                crate::unsubscribe::perform(&message, body, required(input, "unsubscribeUrl")?)?;
                return Ok(json!(true));
            }
            if let Some(index) = input["index"].as_u64() {
                let part = message
                    .attachments()
                    .nth(index as usize)
                    .context("Attachment is unavailable")?;
                return Ok(
                    json!({"name": part.attachment_name().unwrap_or("attachment"), "data": STANDARD.encode(part.contents())}),
                );
            }
            let html = html_body(&message);
            return Ok(json!({
                "body": message.body_text(0).map(|text| text.into_owned()).unwrap_or_default(), "html": html, "calendar": calendar_part(&message),
                "inlineImages": inline_images(&message, html),
                "unsubscribe": crate::unsubscribe::options(&message),
                "bodyVersion": BODY_CACHE_VERSION, "truncated": false,
                "files": message.attachments().map(|part| part.attachment_name().unwrap_or("Attachment")).collect::<Vec<_>>()
            }));
        }
        _ => bail!("Unknown message operation"),
    }
    Ok(Value::Null)
}

fn html_body<'a>(message: &'a mail_parser::Message<'_>) -> Option<&'a str> {
    (0..message.html_body_count()).find_map(|index| {
        let part = message.html_part(index as u32)?;
        match &part.body {
            mail_parser::PartType::Html(html) if !html.trim().is_empty() => Some(html.as_ref()),
            _ => None,
        }
    })
}

fn inline_images(
    message: &mail_parser::Message<'_>,
    html: Option<&str>,
) -> Option<HashMap<String, String>> {
    if !html?
        .as_bytes()
        .windows(4)
        .any(|part| part.eq_ignore_ascii_case(b"cid:"))
    {
        return None;
    }
    let mut images = HashMap::new();
    let mut remaining = 4 * 1024 * 1024;
    for part in &message.parts {
        let (Some(id), Some(content)) = (part.content_id(), part.content_type()) else {
            continue;
        };
        let id = id.trim().trim_matches(['<', '>']);
        let data = part.contents();
        let Some(
            subtype @ ("png" | "jpeg" | "gif" | "webp" | "avif" | "bmp" | "x-icon"
            | "vnd.microsoft.icon"),
        ) = content.subtype()
        else {
            continue;
        };
        if id.is_empty()
            || content.ctype() != "image"
            || part.is_encoding_problem
            || data.is_empty()
            || data.len() > remaining
            || images.contains_key(id)
        {
            continue;
        }
        remaining -= data.len();
        images.insert(
            id.to_owned(),
            format!("data:image/{subtype};base64,{}", STANDARD.encode(data)),
        );
    }
    Some(images)
}

pub fn build_message(
    account: &Value,
    draft: &Value,
    message_id: Option<String>,
) -> Result<Message> {
    let mut builder = Message::builder()
        .from(required(account, "email")?.parse::<Mailbox>()?)
        .subject(draft["subject"].as_str().unwrap_or_default())
        .message_id(message_id);
    if let Some(id) = draft["inReplyTo"].as_str().filter(|id| !id.is_empty()) {
        if id.contains(['\r', '\n']) {
            bail!("Invalid reply identifier");
        }
        builder = builder.in_reply_to(format!("<{}>", id.trim_matches(['<', '>'])));
    }
    if let Some(references) = draft["references"].as_array() {
        let values = references
            .iter()
            .filter_map(Value::as_str)
            .filter(|id| !id.contains(['\r', '\n']))
            .map(|id| format!("<{}>", id.trim_matches(['<', '>'])))
            .collect::<Vec<_>>();
        if !values.is_empty() {
            builder = builder.references(values.join(" "));
        }
    }
    for (field, header) in [("to", 0), ("cc", 1), ("bcc", 2)] {
        for address in draft[field]
            .as_str()
            .unwrap_or_default()
            .split([',', ';'])
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let mailbox = address
                .parse::<Mailbox>()
                .with_context(|| format!("Invalid address: {address}"))?;
            builder = match header {
                1 => builder.cc(mailbox),
                2 => builder.bcc(mailbox),
                _ => builder.to(mailbox),
            };
        }
    }
    let text = draft["body"].as_str().unwrap_or_default().to_owned();
    let mut content = if let Some(html) = draft["html"].as_str().filter(|html| !html.is_empty()) {
        let alternatives = match draft["inlineImages"]
            .as_array()
            .filter(|images| !images.is_empty())
        {
            Some(images) => MultiPart::alternative()
                .singlepart(SinglePart::plain(text))
                .multipart(html_with_images(html, images)?),
            None => MultiPart::alternative_plain_html(text, html.to_owned()),
        };
        MultiPart::mixed().multipart(alternatives)
    } else {
        MultiPart::mixed().singlepart(SinglePart::plain(text))
    };
    if let Some(calendar) = draft["calendar"].as_object() {
        let method = calendar
            .get("method")
            .and_then(Value::as_str)
            .context("Missing calendar method")?;
        if !matches!(method, "REQUEST" | "REPLY" | "CANCEL") {
            bail!("Invalid calendar method");
        }
        let data = calendar
            .get("data")
            .and_then(Value::as_str)
            .context("Missing calendar content")?;
        content = content.singlepart(
            SinglePart::builder()
                .header(ContentType::parse(&format!(
                    "text/calendar; charset=utf-8; method={method}"
                ))?)
                .body(data.to_owned()),
        );
    }
    if let Some(files) = draft["files"].as_array() {
        for file in files {
            let bytes = STANDARD.decode(required(file, "data")?)?;
            let content_type =
                ContentType::parse(file["type"].as_str().unwrap_or("application/octet-stream"))
                    .unwrap_or(ContentType::parse("application/octet-stream")?);
            content = content.singlepart(
                Attachment::new(required(file, "name")?.to_owned()).body(bytes, content_type),
            );
        }
    }
    Ok(builder.multipart(content)?)
}

fn html_with_images(html: &str, images: &[Value]) -> Result<MultiPart> {
    let mut related = MultiPart::related().singlepart(SinglePart::html(html.to_owned()));
    for image in images {
        let cid = required(image, "cid")?;
        if !cid.ends_with("@hajjaj-mail.local")
            || cid.len() > 100
            || !cid
                .bytes()
                .all(|byte| byte.is_ascii_alphanumeric() || b".-@".contains(&byte))
        {
            bail!("Invalid content ID for an inline image");
        }
        let media_type = required(image, "type")?;
        if !matches!(
            media_type,
            "image/png" | "image/jpeg" | "image/gif" | "image/webp"
        ) {
            bail!("Unsupported inline image format");
        }
        let bytes = STANDARD.decode(required(image, "data")?)?;
        related = related.singlepart(
            Attachment::new_inline(cid.to_owned()).body(bytes, ContentType::parse(media_type)?),
        );
    }
    Ok(related)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn signature_logo_survives_mime_round_trip() {
        let cid = "logo-123@hajjaj-mail.local";
        let data = "R0lGODlhAQABAIAAAAUEBAAAACwAAAAAAQABAAACAkQBADs=";
        let html = format!("<p>Hello</p><img src=\"cid:{cid}\" alt=\"Logo\">");
        let draft = json!({
            "to": "recipient@example.org",
            "subject": "Embedded logo",
            "body": "Hello\nLogo",
            "html": html,
            "inlineImages": [{ "cid": cid, "type": "image/gif", "data": data }],
        });
        let bytes = build_message(&json!({"email": "sender@example.org"}), &draft, None)
            .unwrap()
            .formatted();
        let parsed = MessageParser::default().parse(&bytes).unwrap();
        assert_eq!(
            parsed.body_text(0).unwrap().replace("\r\n", "\n").trim(),
            "Hello\nLogo",
        );
        let html = html_body(&parsed).unwrap();
        assert!(html.contains(&format!("cid:{cid}")));
        assert_eq!(
            inline_images(&parsed, Some(html)).unwrap().get(cid),
            Some(&format!("data:image/gif;base64,{data}")),
        );
    }
}

pub struct SubmissionError {
    pub state: &'static str,
    pub message: String,
}

pub fn deliver(
    account: &Value,
    password: &str,
    message: &Message,
) -> std::result::Result<(), SubmissionError> {
    use lettre::transport::smtp::Error;
    let before_send = |error: Error| SubmissionError {
        state: if error.is_permanent() || error.is_tls() || error.is_client() {
            "failed"
        } else {
            "pending"
        },
        message: format!("SMTP connection or authentication failed: {error}"),
    };
    let configuration = |error| SubmissionError {
        state: "failed",
        message: format!("{error}"),
    };
    let host = required(account, "smtpHost").map_err(configuration)?;
    let port = port(account, "smtpPort").map_err(configuration)?;
    let username = required(account, "username").map_err(configuration)?;
    let tls = TlsParameters::new(host.to_owned()).map_err(before_send)?;
    let hello = ClientId::default();
    let implicit_tls = account["smtpMode"] == "tls";
    let mut connection = SmtpConnection::connect(
        (host, port),
        Some(Duration::from_secs(15)),
        &hello,
        implicit_tls.then_some(&tls),
        None,
    )
    .map_err(before_send)?;
    if !implicit_tls {
        connection.starttls(&tls, &hello).map_err(before_send)?;
    }
    if !connection.is_encrypted() {
        return Err(SubmissionError {
            state: "failed",
            message: "SMTP server did not establish TLS.".to_owned(),
        });
    }
    let mechanisms = if account["provider"]
        .as_str()
        .is_some_and(|provider| matches!(provider, "gmail" | "outlook"))
    {
        &[Mechanism::Xoauth2][..]
    } else {
        &[Mechanism::Plain, Mechanism::Login][..]
    };
    connection
        .auth(
            mechanisms,
            &Credentials::new(username.to_owned(), password.to_owned()),
        )
        .map_err(before_send)?;
    connection
        .send(message.envelope(), &message.formatted())
        .map_err(|error| SubmissionError {
            state: if error.is_transient() {
                "pending"
            } else if error.is_permanent() || error.is_client() {
                "failed"
            } else {
                "uncertain"
            },
            message: format!("SMTP submission: {error}"),
        })?;
    Ok(())
}

pub fn save_sent(account: &Value, password: &str, message: &Message) -> bool {
    match account["sentFolder"]
        .as_str()
        .filter(|name| !name.is_empty())
    {
        Some(folder) => session(account, password)
            .and_then(|mut connection| Ok(connection.append(folder, message.formatted())?))
            .is_ok(),
        None => true,
    }
}

pub fn send(account: &Value, password: &str, draft: &Value) -> Result<Value> {
    let message = build_message(account, draft, None)?;
    deliver(account, password, &message).map_err(|error| anyhow::anyhow!(error.message))?;
    Ok(json!({"sentCopySaved":save_sent(account,password,&message)}))
}
