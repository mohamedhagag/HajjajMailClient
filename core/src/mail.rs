use crate::{folder, required};
use anyhow::{Context, Result, bail};
use async_imap::{
    Authenticator, Client, Session,
    extensions::idle::IdleResponse,
    imap_proto::{AttributeValue, MailboxDatum, MessageSection, Response, SectionPath, Status},
    types::{Mailbox as Selected, UnsolicitedResponse},
};
use base64::{Engine, engine::general_purpose::STANDARD};
use lettre::{
    Message,
    message::{Attachment, Mailbox, MultiPart, SinglePart, header::ContentType},
    transport::smtp::{
        authentication::{Credentials, Mechanism},
        client::{SmtpConnection, TlsParameters},
        extension::ClientId,
    },
};
use mail_parser::{AddressList, MessageParser, PartKind};
use serde_json::{Value, json};
use socket2::{SockRef, TcpKeepalive};
use std::{
    borrow::Cow,
    collections::{BTreeSet, HashMap, HashSet},
    fmt,
    future::Future,
    pin::Pin,
    time::{Duration, SystemTime},
};
use tokio::{
    io::{AsyncRead, AsyncWrite},
    net::TcpStream,
};
use tokio_io_timeout::TimeoutStream;

pub trait Transport: AsyncRead + AsyncWrite + fmt::Debug + Send + Unpin {}
impl<T: AsyncRead + AsyncWrite + fmt::Debug + Send + Unpin> Transport for T {}

type Stream = Pin<Box<TimeoutStream<Box<dyn Transport>>>>;
pub type Connection = Session<Stream>;

const NETWORK_TIMEOUT: Duration = Duration::from_secs(15);
/// Restarting IDLE proves that the server still answers, which keepalives alone cannot.
const IDLE_RENEWAL: Duration = Duration::from_secs(9 * 60);

/// The server refused the account's credentials, so retrying them soon is pointless.
#[derive(Debug)]
pub struct SignInRejected(String);
impl fmt::Display for SignInRejected {
    fn fmt(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(formatter, "IMAP sign-in was rejected: {}", self.0)
    }
}
impl std::error::Error for SignInRejected {}

/// Reuse without a check is limited to requests that follow each other closely.
const FRESH: Duration = Duration::from_secs(3);
const CHECK_TIMEOUT: Duration = Duration::from_secs(5);

struct Open {
    connection: Connection,
    owner: Value,
    used: SystemTime,
}

/// Keeps the signed-in connection between requests.
pub struct Reusable {
    runtime: tokio::runtime::Runtime,
    open: Option<Open>,
}

impl Reusable {
    pub fn new() -> Result<Self> {
        Ok(Self {
            runtime: tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()?,
            open: None,
        })
    }

    /// Runs `work` on a signed-in connection. A failure closes the connection, because
    /// unread responses could otherwise be taken for the answer to the next request.
    pub fn with<T>(
        &mut self,
        account: &Value,
        password: &str,
        work: impl AsyncFnOnce(&mut Connection) -> Result<T>,
    ) -> Result<T> {
        let owner = identity(account, password);
        let previous = self.open.take().filter(|open| open.owner == owner);
        let (connection, result) = self.runtime.block_on(async {
            let mut connection = match reuse(previous).await {
                Some(connection) => connection,
                None => session(account, password).await?,
            };
            let result = work(&mut connection).await?;
            anyhow::Ok((connection, result))
        })?;
        self.open = Some(Open {
            connection,
            owner,
            used: SystemTime::now(),
        });
        Ok(result)
    }
}

/// What a connection was opened with. OAuth tokens change hourly while a session stays valid.
fn identity(account: &Value, password: &str) -> Value {
    let secret = account["provider"].is_null().then_some(password);
    json!([
        account["id"],
        account["imapHost"],
        account["imapPort"],
        account["imapMode"],
        account["username"],
        account["provider"],
        secret,
    ])
}

async fn reuse(open: Option<Open>) -> Option<Connection> {
    let Open {
        mut connection,
        used,
        ..
    } = open?;
    // Wall-clock time also advances during sleep, unlike a monotonic clock on Linux.
    if used.elapsed().is_ok_and(|idle| idle < FRESH) {
        return Some(connection);
    }
    let alive = tokio::time::timeout(CHECK_TIMEOUT, perform(&mut connection, "NOOP")).await;
    matches!(alive, Ok(Ok(()))).then_some(connection)
}

pub fn block_on<T>(work: impl Future<Output = Result<T>>) -> Result<T> {
    tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?
        .block_on(work)
}

fn boxed(transport: impl Transport + 'static) -> Stream {
    Box::pin(TimeoutStream::new(Box::new(transport) as Box<dyn Transport>))
}

/// Only the outermost stream carries timeouts. IDLE has to be able to lift them.
fn with_timeouts(transport: impl Transport + 'static) -> Stream {
    let mut stream = boxed(transport);
    stream
        .as_mut()
        .set_read_timeout_pinned(Some(NETWORK_TIMEOUT));
    stream
        .as_mut()
        .set_write_timeout_pinned(Some(NETWORK_TIMEOUT));
    stream
}

fn sign_in_error(error: async_imap::error::Error) -> anyhow::Error {
    use async_imap::error::Error;
    if let Error::No(reason) | Error::Bad(reason) = &error {
        let detail = reason.to_lowercase();
        let temporary = [
            "unavailable",
            "inuse",
            "in use",
            "limit",
            "too many",
            "try again",
            "temporar",
            "serverbug",
            "internal error",
        ]
        .iter()
        .any(|hint| detail.contains(hint));
        if !temporary {
            return SignInRejected(reason.clone()).into();
        }
    }
    anyhow::Error::from(error).context("IMAP sign-in failed")
}

async fn connect(host: &str, port: u16) -> Result<TcpStream> {
    for address in tokio::net::lookup_host((host, port)).await? {
        if let Ok(Ok(stream)) =
            tokio::time::timeout(Duration::from_secs(8), TcpStream::connect(address)).await
        {
            // Routers forget quiet connections without closing them. Probes keep them known,
            // and report a dead one within about two minutes. Mail still works without them.
            let _ = SockRef::from(&stream).set_tcp_keepalive(
                &TcpKeepalive::new()
                    .with_time(Duration::from_secs(60))
                    .with_interval(Duration::from_secs(15))
                    .with_retries(4),
            );
            return Ok(stream);
        }
    }
    bail!("Could not connect to the IMAP server")
}

async fn greeting(client: &mut Client<Stream>) -> Result<()> {
    client
        .read_response()
        .await?
        .context("The IMAP server closed the connection")?;
    Ok(())
}

pub async fn session(account: &Value, password: &str) -> Result<Connection> {
    let host = required(account, "imapHost")?;
    let socket = connect(host, port(account, "imapPort")?).await?;
    let tls = tokio_native_tls::TlsConnector::from(native_tls::TlsConnector::new()?);
    let starttls = account["imapMode"] == "starttls";
    let transport = if starttls {
        let mut plain = Client::new(boxed(socket));
        tokio::time::timeout(NETWORK_TIMEOUT, async {
            greeting(&mut plain).await?;
            plain
                .run_command_and_check_ok("STARTTLS", None)
                .await
                .context("IMAP STARTTLS failed")
        })
        .await
        .context("IMAP STARTTLS timed out")??;
        plain.into_inner()
    } else {
        boxed(socket)
    };
    let secured = tokio::time::timeout(NETWORK_TIMEOUT, tls.connect(host, transport))
        .await
        .context("IMAP TLS connection timed out")?
        .context("IMAP TLS connection failed")?;
    let mut client = Client::new(with_timeouts(secured));
    if !starttls {
        greeting(&mut client).await?;
    }
    sign_in(client, account, password).await
}

async fn sign_in(client: Client<Stream>, account: &Value, password: &str) -> Result<Connection> {
    let username = required(account, "username")?;
    if account["provider"]
        .as_str()
        .is_some_and(|provider| matches!(provider, "gmail" | "outlook"))
    {
        struct Xoauth2(String);
        impl Authenticator for Xoauth2 {
            type Response = String;
            fn process(&mut self, _: &[u8]) -> String {
                // A second challenge carries the error details and expects an empty reply.
                std::mem::take(&mut self.0)
            }
        }
        let sasl = Xoauth2(format!("user={username}\x01auth=Bearer {password}\x01\x01"));
        client.authenticate("XOAUTH2", sasl).await
    } else {
        client.login(username, password).await
    }
    .map_err(|(error, _)| sign_in_error(error))
}

/// Asks the server to announce mail in every folder on one connection (RFC 5465).
const ALL_FOLDERS: &str = "NOTIFY SET (selected (MessageNew MessageExpunge FlagChange)) \
    (personal (MessageNew MessageExpunge))";

/// Reports changes in `folder`. While watching the inbox, servers that support it
/// also report the other folders, each as `changed` followed by its name in JSON.
pub async fn watch(
    account: &Value,
    password: &str,
    folder: &str,
    mut event: impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    let mut connection = session(account, password).await?;
    if !supports(&mut connection, "IDLE").await? {
        event("unsupported")?;
        return Ok(());
    }
    let notify = folder == "INBOX" && supports(&mut connection, "NOTIFY").await?;
    connection.examine(folder).await?;
    let everywhere = notify && notify_everywhere(&mut connection).await?;
    if everywhere {
        event("all-folders")?;
    }
    listen(connection, IDLE_RENEWAL, everywhere, event).await
}

/// Returns false when the server refuses, for example because there are too many folders.
async fn notify_everywhere(connection: &mut Connection) -> Result<bool> {
    use async_imap::error::Error;
    match connection.run_command_and_check_ok(ALL_FOLDERS).await {
        Ok(()) => Ok(true),
        Err(Error::No(_) | Error::Bad(_)) => Ok(false),
        Err(error) => Err(error.into()),
    }
}

fn change_in(folder: &str) -> String {
    if folder.eq_ignore_ascii_case("INBOX") {
        "changed".into()
    } else {
        // Dovecot sends these names as plain UTF-8, unlike the names in its folder list.
        format!("changed {}", json!(folder::encode(folder)))
    }
}

/// Reports changes until the connection fails.
async fn listen(
    mut connection: Connection,
    renewal: Duration,
    everywhere: bool,
    mut event: impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    // Mail can also be announced while IDLE starts or stops, outside the wait below.
    let announced = connection.unsolicited_responses.clone();
    loop {
        let mut idle = connection.idle();
        idle.init().await?;
        // IDLE is silent until something happens, so the wait below sets the limit.
        idle.as_mut().as_mut().set_read_timeout_pinned(None);
        event("listening")?;
        let mut missed = BTreeSet::new();
        while let Ok(response) = announced.try_recv() {
            match response {
                UnsolicitedResponse::Exists(_) => missed.insert(change_in("INBOX")),
                UnsolicitedResponse::Status { mailbox, .. } => missed.insert(change_in(&mailbox)),
                _ => false,
            };
        }
        for change in missed {
            event(&change)?;
        }
        // The library's own limit restarts with every keepalive from the server.
        let waited = {
            let (wait, _interrupt) = idle.wait();
            tokio::time::timeout(renewal, wait).await
        };
        let mut renew = false;
        match waited.unwrap_or(Ok(IdleResponse::Timeout))? {
            IdleResponse::NewData(data) => match data.parsed() {
                Response::MailboxData(MailboxDatum::Status { mailbox, .. }) => {
                    event(&change_in(mailbox))?
                }
                _ => event("changed")?,
            },
            IdleResponse::ManualInterrupt => bail!("The IMAP server closed the connection"),
            IdleResponse::Timeout => renew = true,
        }
        idle.as_mut()
            .as_mut()
            .set_read_timeout_pinned(Some(NETWORK_TIMEOUT));
        connection = idle.done().await?;
        // A server may stop announcing folders when it is overloaded, so ask again.
        if everywhere && renew {
            notify_everywhere(&mut connection).await?;
        }
    }
}

fn calendar_part(message: &mail_parser::Message<'_>) -> Option<String> {
    message.parts().find_map(|part| {
        if !part.is_content_type("text", "calendar") || part.decoded_len() > 131_072 {
            return None;
        }
        part.text().map(|text| text.into_owned())
    })
}

fn port(account: &Value, key: &str) -> Result<u16> {
    account[key]
        .as_u64()
        .and_then(|port| u16::try_from(port).ok())
        .filter(|port| *port > 0)
        .with_context(|| format!("Invalid {key}"))
}

pub async fn folders(connection: &mut Connection, check_status: bool) -> Result<Value> {
    let mut result = Vec::new();
    if check_status {
        // Servers may report old numbers for the open folder. INBOX is skipped below.
        connection.examine("INBOX").await?;
    }
    for listed in list(connection).await? {
        let selectable = !listed.attributes.iter().any(|value| {
            let flag = value.trim_start_matches('\\');
            flag.eq_ignore_ascii_case("noselect") || flag.eq_ignore_ascii_case("nonexistent")
        });
        let name = listed.name;
        let mut entry = json!({
            "name": name, "label": folder::decode(&name),
            "delimiter": listed.delimiter, "attributes": listed.attributes,
        });
        if check_status && selectable && !name.eq_ignore_ascii_case("INBOX") {
            match connection
                .status(&name, "(MESSAGES UIDNEXT UIDVALIDITY UNSEEN)")
                .await
            {
                Ok(status) => entry["syncState"] = json!(folder_sync_state(&status)),
                Err(async_imap::error::Error::No(_) | async_imap::error::Error::Bad(_)) => {}
                Err(error) => return Err(error.into()),
            }
        }
        result.push(entry);
    }
    Ok(json!(result))
}

struct Listed {
    name: String,
    delimiter: Option<String>,
    attributes: Vec<String>,
}

/// Runs a command and collects what `read` picks from its untagged responses.
///
/// async-imap ends its response streams quietly when the server answers NO or BAD or closes the
/// connection, which makes a failure look like an empty result. This checks the final answer.
async fn request<T>(
    connection: &mut Connection,
    command: &str,
    read: impl Fn(&Response<'_>) -> Option<T>,
) -> Result<Vec<T>> {
    let id = connection.run_command(command).await?;
    let mut results = Vec::new();
    while let Some(response) = connection.read_response().await? {
        if let Response::Done {
            tag,
            status,
            outcome,
        } = response.parsed()
            && *tag == id
        {
            if matches!(status, Status::Ok) {
                return Ok(results);
            }
            let reason = outcome.information.as_deref().unwrap_or("no reason given");
            bail!("The mail server refused the request: {reason}");
        }
        results.extend(read(response.parsed()));
    }
    bail!("The mail server closed the connection")
}

async fn perform(connection: &mut Connection, command: &str) -> Result<()> {
    request(connection, command, |_| None::<()>).await?;
    Ok(())
}

async fn supports(connection: &mut Connection, capability: &str) -> Result<bool> {
    // An empty list means the connection ended, not that the server supports nothing.
    let capabilities = connection.capabilities().await?;
    if capabilities.is_empty() {
        bail!("The mail server closed the connection");
    }
    Ok(capabilities.has_str(capability))
}

async fn search(connection: &mut Connection, query: &str) -> Result<HashSet<u32>> {
    let command = format!("UID SEARCH {query}");
    let results = request(connection, &command, |response| match response {
        Response::MailboxData(MailboxDatum::Search(uids)) => Some(uids.clone()),
        _ => None,
    })
    .await?;
    Ok(results.into_iter().flatten().collect())
}

/// Finds messages with `text` in the subject, sender, recipients or body.
async fn search_text(connection: &mut Connection, text: &str) -> Result<HashSet<u32>> {
    let text: String = text.chars().filter(|ch| !ch.is_control()).collect();
    let charset = if text.is_ascii() {
        ""
    } else {
        "CHARSET UTF-8 "
    };
    let size = text.len();
    // The text goes in IMAP literals, which carry any language and need no escaping.
    let id = connection
        .run_command(format!("UID SEARCH {charset}OR OR OR SUBJECT {{{size}}}"))
        .await?;
    let mut keys = ["FROM", "TO", "BODY"].into_iter();
    let mut left = 4;
    let mut uids = HashSet::new();
    while let Some(response) = connection.read_response().await? {
        match response.parsed() {
            Response::Continue { .. } if left > 0 => {
                left -= 1;
                let next = keys
                    .next()
                    .map(|key| format!(" {key} {{{size}}}"))
                    .unwrap_or_default();
                connection
                    .run_command_untagged(format!("{text}{next}"))
                    .await?;
            }
            Response::MailboxData(MailboxDatum::Search(found)) => uids.extend(found),
            Response::Done {
                tag,
                status,
                outcome,
            } if *tag == id => {
                if matches!(status, Status::Ok) {
                    return Ok(uids);
                }
                let reason = outcome.information.as_deref().unwrap_or("no reason given");
                bail!("The mail server refused the search: {reason}");
            }
            _ => {}
        }
    }
    bail!("The mail server closed the connection")
}

async fn list(connection: &mut Connection) -> Result<Vec<Listed>> {
    request(connection, "LIST \"\" \"*\"", |response| match response {
        Response::MailboxData(MailboxDatum::List(entry)) => Some(Listed {
            name: entry.name.to_string(),
            delimiter: entry.delimiter.as_deref().map(str::to_owned),
            attributes: entry
                .name_attributes
                .iter()
                .map(folder::attribute)
                .collect(),
        }),
        _ => None,
    })
    .await
}

fn folder_sync_state(status: &Selected) -> Option<[u32; 4]> {
    Some([
        status.exists,
        status.uid_next?,
        status.uid_validity?,
        status.unseen?,
    ])
}

#[derive(Default)]
struct Fetched {
    uid: Option<u32>,
    size: Option<u32>,
    seen: bool,
    starred: bool,
    content: Option<Vec<u8>>,
}

async fn fetch(connection: &mut Connection, set: &str, query: &str) -> Result<Vec<Fetched>> {
    let command = format!("UID FETCH {set} {query}");
    request(connection, &command, |response| match response {
        Response::Fetch(_, values) => Some(fetched(values)),
        _ => None,
    })
    .await
}

fn fetched(values: &[AttributeValue<'_>]) -> Fetched {
    let mut item = Fetched::default();
    for value in values {
        match value {
            AttributeValue::Uid(uid) => item.uid = Some(*uid),
            AttributeValue::Rfc822Size(size) => item.size = Some(*size),
            AttributeValue::Flags(flags) => {
                let has = |name: &str| flags.iter().any(|flag| flag.eq_ignore_ascii_case(name));
                item.seen = has("\\Seen");
                item.starred = has("\\Flagged");
            }
            AttributeValue::BodySection {
                section: None | Some(SectionPath::Full(MessageSection::Header)),
                data: Some(content),
                ..
            } => item.content = Some(content.to_vec()),
            _ => {}
        }
    }
    item
}

async fn store(connection: &mut Connection, set: &str, change: &str) -> Result<()> {
    perform(connection, &format!("UID STORE {set} {change}")).await
}

async fn expunge(connection: &mut Connection, set: &str) -> Result<()> {
    perform(connection, &format!("UID EXPUNGE {set}")).await
}

/// Permanently deletes messages from a spam or trash folder. `None` empties the folder of
/// everything present when the command starts, so mail arriving meanwhile is kept.
pub async fn delete_forever(
    connection: &mut Connection,
    name: &str,
    selection: Option<(&[u32], u32)>,
) -> Result<HashSet<u32>> {
    let disposable = list(connection).await?.iter().any(|entry| {
        entry.name == name
            && folder::is_disposable(name, entry.delimiter.as_deref(), &entry.attributes)
    });
    if !disposable {
        bail!("Messages can only be deleted permanently from a Spam or Trash folder.");
    }
    let uidplus = supports(connection, "UIDPLUS").await?;
    let mailbox = connection.select(name).await?;
    let uids = match selection {
        Some((uids, validity)) => {
            if mailbox.uid_validity != Some(validity) {
                bail!("The mailbox changed. Sync it before trying again.");
            }
            if !uidplus {
                bail!("This server can only empty the whole folder.");
            }
            uids.iter().copied().collect()
        }
        None => search(connection, "ALL").await?,
    };
    for set in folder::uid_sets(uids.iter().copied()) {
        store(connection, &set, "+FLAGS.SILENT (\\Deleted)").await?;
        if uidplus {
            expunge(connection, &set).await?;
        }
    }
    if !uidplus && !uids.is_empty() {
        perform(connection, "EXPUNGE").await?;
    }
    Ok(uids)
}

pub async fn mark_all_read(connection: &mut Connection, name: &str) -> Result<()> {
    connection.select(name).await?;
    let unseen = search(connection, "UNSEEN").await?;
    for set in folder::uid_sets(unseen) {
        store(connection, &set, "+FLAGS.SILENT (\\Seen)").await?;
    }
    Ok(())
}

const PREVIEW_LIMIT: usize = 98_304;
const BODY_CACHE_VERSION: u8 = 1;

pub async fn sync(
    connection: &mut Connection,
    account: &Value,
    folder: &str,
    db: &rusqlite::Connection,
    limit: usize,
) -> Result<(u32, HashSet<u32>, Vec<Value>)> {
    let mailbox = connection.examine(folder).await?;
    let validity = mailbox
        .uid_validity
        .context("Server did not send UIDVALIDITY")?;
    let uids = search(connection, "ALL").await?;
    let newest = newest(&uids, limit);
    let messages = refresh(connection, account, folder, db, validity, &newest, false).await?;
    Ok((validity, uids, messages))
}

pub struct Matches {
    pub validity: u32,
    pub total: usize,
    pub uids: Vec<u32>,
    pub messages: Vec<Value>,
}

/// Searches a whole folder on the server and downloads the newest matches.
pub async fn find(
    connection: &mut Connection,
    account: &Value,
    folder: &str,
    db: &rusqlite::Connection,
    text: &str,
    limit: usize,
) -> Result<Matches> {
    let validity = connection
        .examine(folder)
        .await?
        .uid_validity
        .context("Server did not send UIDVALIDITY")?;
    let all = search_text(connection, text).await?;
    let uids = newest(&all, limit);
    let messages = refresh(connection, account, folder, db, validity, &uids, true).await?;
    Ok(Matches {
        validity,
        total: all.len(),
        uids,
        messages,
    })
}

fn newest(uids: &HashSet<u32>, limit: usize) -> Vec<u32> {
    let mut ordered: Vec<_> = uids.iter().copied().collect();
    ordered.sort_unstable_by(|a, b| b.cmp(a));
    ordered.truncate(limit);
    ordered
}

/// Returns the messages that are new to the cache or changed on the server. Messages that only
/// a search has downloaded are marked `found`, which keeps them out of the folder's own list.
async fn refresh(
    connection: &mut Connection,
    account: &Value,
    folder: &str,
    db: &rusqlite::Connection,
    validity: u32,
    uids: &[u32],
    found: bool,
) -> Result<Vec<Value>> {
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
    for batch in uids.chunks(100) {
        let set = batch
            .iter()
            .map(u32::to_string)
            .collect::<Vec<_>>()
            .join(",");
        for item in fetch(connection, &set, "(UID FLAGS RFC822.SIZE)").await? {
            let Some(uid) = item.uid else { continue };
            if let Some(mut message) = cached
                .remove(&uid)
                .filter(|message| message.get("html").is_some())
            {
                let seen = item.seen;
                let starred = item.starred;
                let upgrade = message["bodyVersion"] != BODY_CACHE_VERSION;
                if upgrade {
                    message["bodyVersion"] = json!(BODY_CACHE_VERSION);
                    if item.size.is_some_and(|size| size as usize > PREVIEW_LIMIT) {
                        // Older versions cached the full plain text without its HTML alternative.
                        message["truncated"] = json!(true);
                    }
                }
                let listed = !found
                    && message
                        .as_object_mut()
                        .is_some_and(|message| message.remove("found").is_some());
                if upgrade || listed || message["read"] != seen || message["starred"] != starred {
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
        let query = format!("(UID FLAGS RFC822.SIZE BODY.PEEK[]<0.{PREVIEW_LIMIT}>)");
        for item in fetch(connection, &set, &query).await? {
            let Some(uid) = item.uid else { continue };
            let Some(body) = item.content.as_deref() else {
                continue;
            };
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
            let files = message
                .attachments()
                .map(|part| part.attachment_name().unwrap_or("Attachment").to_owned())
                .collect::<Vec<_>>();
            let html = html_body(&message);
            let truncated = item.size.map_or(body.len() >= PREVIEW_LIMIT, |size| {
                size as usize > body.len()
            });
            let mut message = json!({
                "id": format!("{}:{folder}:{validity}:{uid}", required(account, "id")?),
                "uid": uid, "folder": folder, "from": sender, "address": address,
                "to": addresses(message.to()), "cc": addresses(message.cc()), "replyTo": reply_to(&message), "messageId": message.message_id(),
                "references": message.references().map(|values| values.iter().collect::<Vec<_>>()).unwrap_or_default(),
                "subject": message.subject().filter(|subject| !subject.is_empty()).unwrap_or("(No subject)"),
                "date": message.date().and_then(|date| jiff::Timestamp::from_second(date.to_timestamp()).ok()).map(|date| date.to_string()).unwrap_or_default(),
                "body": text, "html": html, "preview": preview, "files": files, "calendar": calendar_part(&message),
                "unsubscribe": crate::unsubscribe::options(&message),
                "inlineImages": (!truncated).then(|| inline_images(&message, html.as_deref())).flatten(),
                "bodyVersion": BODY_CACHE_VERSION,
                "truncated": truncated,
                "read": item.seen,
                "starred": item.starred,
            });
            if found {
                message["found"] = json!(true);
            }
            messages.push(message);
        }
    }
    Ok(messages)
}

pub async fn store_flag(
    connection: &mut Connection,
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
    store(
        connection,
        &uid.to_string(),
        &format!("{action}FLAGS.SILENT ({flag})"),
    )
    .await
}

pub async fn message_action(
    connection: &mut Connection,
    command: &str,
    folder: &str,
    uids: &[u32],
    validity: u32,
    input: &Value,
) -> Result<Value> {
    let mailbox = if command == "move" {
        connection.select(folder).await?
    } else {
        connection.examine(folder).await?
    };
    let uid = uids.first().context("Invalid message ID")?.to_string();
    if mailbox.uid_validity != Some(validity) {
        bail!("The mailbox changed. Sync it before trying again.");
    }
    match command {
        "move" => {
            let destination = required(input, "destination")?;
            let can_move = supports(connection, "MOVE").await?;
            if !can_move && !supports(connection, "UIDPLUS").await? {
                bail!("This server requires MOVE or UIDPLUS to move one message safely.");
            }
            for set in folder::uid_sets(uids.iter().copied()) {
                if can_move {
                    connection.uid_mv(&set, destination).await?;
                } else {
                    connection.uid_copy(&set, destination).await?;
                    store(connection, &set, "+FLAGS.SILENT (\\Deleted)").await?;
                    expunge(connection, &set).await?;
                }
            }
        }
        "unsubscribe_headers" => {
            let items = fetch(connection, &uid, "(BODY.PEEK[HEADER])").await?;
            let header = items
                .first()
                .and_then(|item| item.content.as_deref())
                .context("Message headers are unavailable")?;
            let message = MessageParser::default().parse_headers(header);
            return Ok(json!(
                message.as_ref().and_then(crate::unsubscribe::options)
            ));
        }
        "attachment" | "message_source" | "unsubscribe" => {
            let items = fetch(connection, &uid, "(RFC822.SIZE BODY.PEEK[]<0.26214401>)").await?;
            let item = items.first().context("Message is unavailable")?;
            let body = item.content.as_deref().context("Message is unavailable")?;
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
                crate::unsubscribe::verify(&message, body, required(input, "unsubscribeUrl")?)
                    .await?;
                return Ok(json!(true));
            }
            if let Some(index) = input["index"].as_u64() {
                let part = message
                    .attachments()
                    .nth(index as usize)
                    .context("Attachment is unavailable")?;
                return Ok(
                    json!({"name": part.attachment_name().unwrap_or("attachment"), "data": STANDARD.encode(part.decoded())}),
                );
            }
            let html = html_body(&message);
            return Ok(json!({
                "body": message.body_text(0).map(|text| text.into_owned()).unwrap_or_default(), "html": html, "calendar": calendar_part(&message),
                "inlineImages": inline_images(&message, html.as_deref()),
                "unsubscribe": crate::unsubscribe::options(&message),
                "bodyVersion": BODY_CACHE_VERSION, "truncated": false,
                "files": message.attachments().map(|part| part.attachment_name().unwrap_or("Attachment")).collect::<Vec<_>>()
            }));
        }
        _ => bail!("Unknown message operation"),
    }
    Ok(Value::Null)
}

fn addresses(header: Option<AddressList<'_>>) -> Vec<String> {
    header
        .map(|list| {
            list.mailboxes()
                .filter_map(|mailbox| mailbox.address().map(str::to_owned))
                .filter(|address| !address.is_empty())
                .collect()
        })
        .unwrap_or_default()
}

/// Uses the first Reply-To header with an address, because some senders add an empty copy.
fn reply_to(message: &mail_parser::Message<'_>) -> Vec<String> {
    message
        .headers()
        .all("Reply-To")
        .map(|header| {
            let raw = [b"Reply-To:", header.raw_value(), b"\r\n\r\n"].concat();
            MessageParser::default()
                .parse_headers(&raw)
                .map(|parsed| addresses(parsed.reply_to()))
                .unwrap_or_default()
        })
        .find(|found| !found.is_empty())
        .unwrap_or_default()
}

fn html_body<'a>(message: &'a mail_parser::Message<'a>) -> Option<Cow<'a, str>> {
    message
        .html_body()
        .filter(|part| matches!(part.kind(), PartKind::Html))
        .filter_map(|part| part.text())
        .find(|html| !html.trim().is_empty())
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
    for part in message.parts() {
        let (Some(id), Some(content)) = (part.content_id(), part.content_type()) else {
            continue;
        };
        let id = id.trim().trim_matches(['<', '>']);
        let subtype = content.subtype().map(str::to_ascii_lowercase);
        let Some(
            subtype @ ("png" | "jpeg" | "gif" | "webp" | "avif" | "bmp" | "x-icon"
            | "vnd.microsoft.icon"),
        ) = subtype.as_deref()
        else {
            continue;
        };
        let (data, problems) = part.decoded_checked();
        if id.is_empty()
            || !content.ctype().eq_ignore_ascii_case("image")
            || !problems.is_empty()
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
        Some(name) => block_on(async {
            let mut connection = session(account, password).await?;
            connection
                .append(folder::encode(name), None, None, message.formatted())
                .await?;
            Ok(())
        })
        .is_ok(),
        None => true,
    }
}

pub fn send(account: &Value, password: &str, draft: &Value) -> Result<Value> {
    let message = build_message(account, draft, None)?;
    deliver(account, password, &message).map_err(|error| anyhow::anyhow!(error.message))?;
    Ok(json!({"sentCopySaved":save_sent(account,password,&message)}))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reply_to_survives_common_header_variants() {
        for (header, expected) in [
            ("Reply-To: a@r.example", vec!["a@r.example"]),
            (
                "reply-to:\r\n \"Support, Team\"\r\n <a@r.example>",
                vec!["a@r.example"],
            ),
            (
                "Reply-To: a@r.example, B <b@r.example>",
                vec!["a@r.example", "b@r.example"],
            ),
            ("Reply-To: a@r.example\r\nReply-To: ", vec!["a@r.example"]),
            ("Reply-To: ", vec![]),
            ("X-Other: 1", vec![]),
        ] {
            let raw = format!("From: s@x.example\r\n{header}\r\n\r\nHello\r\n");
            let message = MessageParser::default().parse(raw.as_bytes()).unwrap();
            assert_eq!(reply_to(&message), expected, "{header}");
        }
    }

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
            inline_images(&parsed, Some(&html)).unwrap().get(cid),
            Some(&format!("data:image/gif;base64,{data}")),
        );
    }

    /// Signs in to a scripted server that gives `answer` to the first UID SEARCH.
    fn search_with(answer: &'static str) -> Result<HashSet<u32>> {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        block_on(async {
            let (near, far) = tokio::io::duplex(4096);
            let server = async move {
                let mut far = BufReader::new(far);
                far.write_all(b"* OK ready\r\n").await?;
                let mut line = String::new();
                while far.read_line(&mut line).await? > 0 {
                    let tag = line.split(' ').next().unwrap_or_default();
                    let reply = if line.contains("SEARCH") {
                        answer.replace("TAG", tag)
                    } else {
                        format!("{tag} OK done\r\n")
                    };
                    far.write_all(reply.as_bytes()).await?;
                    if line.contains("SEARCH") {
                        break;
                    }
                    line.clear();
                }
                Ok::<_, anyhow::Error>(())
            };
            let client = async {
                let mut client = Client::new(with_timeouts(near));
                greeting(&mut client).await?;
                let account = json!({ "username": "u" });
                let mut connection = sign_in(client, &account, "p").await?;
                search(&mut connection, "ALL").await
            };
            let (served, found) = tokio::join!(server, client);
            served?;
            found
        })
    }

    #[test]
    fn server_failures_are_never_empty_results() {
        let found = search_with("* SEARCH 4 7\r\nTAG OK done\r\n").unwrap();
        assert_eq!(found, HashSet::from([4, 7]));
        assert!(
            search_with("* SEARCH\r\nTAG OK done\r\n")
                .unwrap()
                .is_empty()
        );
        for failure in [
            "TAG NO [UNAVAILABLE] try later\r\n",
            "TAG BAD what\r\n",
            "* SEARCH 4\r\n",
            "* BYE shutting down\r\n",
        ] {
            assert!(search_with(failure).is_err(), "{failure}");
        }
    }

    /// Runs a text search against a server that asks for each literal, as RFC 3501 requires.
    fn text_search(text: &'static str) -> (Vec<String>, Result<HashSet<u32>>) {
        use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
        block_on(async {
            let (near, far) = tokio::io::duplex(4096);
            let server = async move {
                let mut far = BufReader::new(far);
                far.write_all(b"* OK ready\r\n").await?;
                let mut keys = Vec::new();
                loop {
                    let mut line = String::new();
                    far.read_line(&mut line).await?;
                    let tag = line.split(' ').next().unwrap_or_default().to_owned();
                    if !line.contains("SEARCH") {
                        far.write_all(format!("{tag} OK done\r\n").as_bytes())
                            .await?;
                        continue;
                    }
                    while let Some((key, size)) = line.trim_end().rsplit_once('{') {
                        keys.push(
                            if keys.is_empty() {
                                key.split_once(' ').unwrap().1
                            } else {
                                key.trim_start()
                            }
                            .to_owned(),
                        );
                        let mut literal = vec![0; size.trim_end_matches('}').parse()?];
                        far.write_all(b"+ go on\r\n").await?;
                        far.read_exact(&mut literal).await?;
                        assert_eq!(literal, text.as_bytes());
                        line.clear();
                        far.read_line(&mut line).await?;
                    }
                    far.write_all(format!("* SEARCH 9 12\r\n{tag} OK done\r\n").as_bytes())
                        .await?;
                    return Ok::<_, anyhow::Error>(keys);
                }
            };
            let client = async {
                let mut client = Client::new(with_timeouts(near));
                greeting(&mut client).await?;
                let account = json!({ "username": "u" });
                let mut connection = sign_in(client, &account, "p").await?;
                search_text(&mut connection, text).await
            };
            let (keys, found) = tokio::join!(server, client);
            Ok((keys?, found))
        })
        .unwrap()
    }

    #[test]
    fn text_searches_cover_the_body_in_any_language() {
        let (keys, found) = text_search("50% \"off\" {3}");
        assert_eq!(
            keys,
            ["UID SEARCH OR OR OR SUBJECT ", "FROM ", "TO ", "BODY "]
        );
        assert_eq!(found.unwrap(), HashSet::from([9, 12]));
        let (keys, found) = text_search("فاتورة");
        assert_eq!(keys[0], "UID SEARCH CHARSET UTF-8 OR OR OR SUBJECT ");
        assert_eq!(found.unwrap().len(), 2);
    }

    /// Watches a scripted folder that answers each IDLE with the next entry of `script`.
    fn events_from(script: Vec<&'static str>, renewal: Duration) -> Vec<String> {
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
        block_on(async {
            let (near, far) = tokio::io::duplex(4096);
            let server = async move {
                let mut far = BufReader::new(far);
                far.write_all(b"* OK ready\r\n").await?;
                let mut script = script.into_iter();
                let mut idle = String::new();
                let mut line = String::new();
                while far.read_line(&mut line).await? > 0 {
                    let tag = line.split(' ').next().unwrap_or_default();
                    if line.trim_end().ends_with("IDLE") {
                        idle = tag.to_owned();
                        let Some(answer) = script.next() else { break };
                        far.write_all(answer.as_bytes()).await?;
                    } else {
                        let tag = if line.starts_with("DONE") { &idle } else { tag };
                        far.write_all(format!("{tag} OK done\r\n").as_bytes())
                            .await?;
                    }
                    line.clear();
                }
                Ok::<_, anyhow::Error>(())
            };
            let mut events = Vec::new();
            let client = async {
                let mut client = Client::new(with_timeouts(near));
                greeting(&mut client).await?;
                let connection = sign_in(client, &json!({ "username": "u" }), "p").await?;
                listen(connection, renewal, false, |event| {
                    events.push(event.to_owned());
                    Ok(())
                })
                .await
            };
            let (served, ended) = tokio::join!(server, client);
            served?;
            assert!(ended.is_err(), "a closed connection has to be reported");
            Ok(events)
        })
        .unwrap()
    }

    #[test]
    fn idle_reports_mail_whenever_it_is_announced() {
        let hour = Duration::from_secs(3600);
        assert_eq!(
            events_from(vec!["+ idling\r\n* 4 EXISTS\r\n"], hour),
            ["listening", "changed"]
        );
        // Announced just before the server confirms IDLE.
        assert_eq!(
            events_from(vec!["* 4 EXISTS\r\n+ idling\r\n* 5 EXISTS\r\n"], hour),
            ["listening", "changed", "changed"]
        );
    }

    #[test]
    fn other_folders_are_reported_by_name() {
        let script = "* STATUS Lists (MESSAGES 1)\r\n* STATUS Lists (MESSAGES 2)\r\n\
            + idling\r\n* STATUS \"Café a\" (MESSAGES 3 UIDNEXT 4)\r\n";
        assert_eq!(
            events_from(vec![script], Duration::from_secs(3600)),
            ["listening", "changed \"Lists\"", "changed \"Caf&AOk- a\""]
        );
    }

    #[test]
    fn idle_restarts_on_time_without_reporting_mail() {
        let quiet = "+ idling\r\n* OK Still here\r\n";
        assert_eq!(
            events_from(vec![quiet, quiet], Duration::from_millis(50)),
            ["listening", "listening"]
        );
    }
}
