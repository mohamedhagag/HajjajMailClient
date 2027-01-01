mod dav;
mod folder;
mod mail;
mod outbox;
mod unsubscribe;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, OptionalExtension, params};
use serde_json::{Value, json};
use std::io::{self, Read, Write};

fn required<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .with_context(|| format!("{key} is required"))
}

/// A cached message without its inline images, which are loaded when it is opened.
const LISTED: &str = "CASE WHEN json_type(data, '$.inlineImages') = 'object'
                     THEN json_remove(json_set(data, '$.inlineImagesCached', json('true')), '$.inlineImages')
                     ELSE data END";

fn cache(db: &Connection, account: &str, folder: &str) -> Result<Value> {
    let mut statement = db.prepare(&format!(
        "SELECT {LISTED} FROM messages
          WHERE account=?1 AND folder=?2 AND json_extract(data, '$.found') IS NULL
          ORDER BY uid DESC LIMIT 500"
    ))?;
    let rows = statement.query_map(params![account, folder], |row| row.get::<_, String>(0))?;
    let messages = rows
        .map(|row| Ok(serde_json::from_str::<Value>(&row?)?))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!(messages))
}

/// Saves messages and drops those from an earlier generation of the folder.
fn save(
    db: &Connection,
    account: &str,
    folder: &str,
    validity: u32,
    messages: &[Value],
) -> Result<()> {
    db.execute(
        "DELETE FROM messages WHERE account=?1 AND folder=?2 AND validity<>?3",
        params![account, folder, validity],
    )?;
    for message in messages {
        db.execute(
            "INSERT OR REPLACE INTO messages VALUES (?1, ?2, ?3, ?4, ?5)",
            params![
                account,
                folder,
                message["uid"].as_i64(),
                validity,
                message.to_string()
            ],
        )?;
    }
    Ok(())
}

fn run(input: &Value, reusable: &mut mail::Reusable) -> Result<Value> {
    let command = required(input, "command")?;
    if command.starts_with("dav_") {
        return dav::execute(command, input);
    }
    if command.starts_with("outbox_") {
        return outbox::execute(command, input);
    }
    let account = &input["account"];
    let id = required(account, "id")?;
    let folder = input["folder"].as_str().unwrap_or("INBOX");
    let password = input["password"].as_str().unwrap_or_default();
    if command == "send" {
        return mail::send(account, password, &input["draft"]);
    }
    if command == "folders" {
        let check_status = input["checkStatus"].as_bool().unwrap_or(false);
        return reusable.with(account, password, async |connection| {
            mail::folders(connection, check_status).await
        });
    }
    let mut db = Connection::open(required(input, "db")?)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch("PRAGMA journal_mode=WAL;
        CREATE TABLE IF NOT EXISTS messages (
        account TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL, validity INTEGER NOT NULL, data TEXT NOT NULL,
        PRIMARY KEY (account, folder, uid)
    );
    CREATE TABLE IF NOT EXISTS pending_flags (
      account TEXT NOT NULL, folder TEXT NOT NULL, uid INTEGER NOT NULL, validity INTEGER NOT NULL,
      flag TEXT NOT NULL, enabled BOOLEAN NOT NULL, PRIMARY KEY(account, folder, uid, validity, flag)
    );")?;
    match command {
        "cache" => cache(&db, id, folder),
        "cache_inline_images" => {
            let data: String = db.query_row(
                "SELECT COALESCE(json_extract(data, '$.inlineImages'), '{}')
                   FROM messages WHERE account=?1 AND folder=?2 AND uid=?3 AND json_extract(data, '$.id')=?4",
                params![id, folder, input["uid"].as_i64(), required(input, "messageId")?],
                |row| row.get(0),
            ).context("This message is no longer cached")?;
            Ok(serde_json::from_str(&data)?)
        }
        "purge" => {
            let transaction = db.transaction()?;
            transaction.execute("DELETE FROM messages WHERE account=?1", [id])?;
            transaction.execute("DELETE FROM pending_flags WHERE account=?1", [id])?;
            transaction.commit()?;
            Ok(Value::Null)
        }
        "sync" => {
            let limit = input["limit"].as_u64().unwrap_or(100).clamp(100, 500) as usize;
            let (validity, live_uids, messages) =
                reusable.with(account, password, async |connection| {
                    flush_flags(&db, connection, id, folder).await?;
                    mail::sync(connection, account, folder, &db, limit).await
                })?;
            let transaction = db.transaction()?;
            save(&transaction, id, folder, validity, &messages)?;
            let cached_uids = {
                let mut statement = transaction
                    .prepare("SELECT uid FROM messages WHERE account=?1 AND folder=?2")?;
                statement
                    .query_map(params![id, folder], |row| row.get::<_, u32>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?
            };
            for uid in cached_uids {
                if !live_uids.contains(&uid) {
                    transaction.execute(
                        "DELETE FROM messages WHERE account=?1 AND folder=?2 AND uid=?3",
                        params![id, folder, uid],
                    )?;
                }
            }
            transaction.commit()?;
            cache(&db, id, folder)
        }
        "search" => {
            let text = required(input, "query")?;
            let matches = reusable.with(account, password, async |connection| {
                flush_flags(&db, connection, id, folder).await?;
                mail::find(connection, account, folder, &db, text, 100).await
            })?;
            let transaction = db.transaction()?;
            save(
                &transaction,
                id,
                folder,
                matches.validity,
                &matches.messages,
            )?;
            transaction.commit()?;
            let mut statement = db.prepare(&format!(
                "SELECT {LISTED} FROM messages WHERE account=?1 AND folder=?2 AND uid=?3"
            ))?;
            let mut messages = Vec::new();
            for uid in &matches.uids {
                let row = statement
                    .query_row(params![id, folder, uid], |row| row.get::<_, String>(0))
                    .optional()?;
                if let Some(data) = row {
                    messages.push(serde_json::from_str::<Value>(&data)?);
                }
            }
            Ok(json!({ "messages": messages, "total": matches.total }))
        }
        "mark_all_read" => {
            reusable.with(account, password, async |connection| {
                mail::mark_all_read(connection, folder).await
            })?;
            let transaction = db.transaction()?;
            transaction.execute(
                "DELETE FROM pending_flags WHERE account=?1 AND folder=?2 AND flag='read'",
                params![id, folder],
            )?;
            transaction.execute(
                "UPDATE messages SET data=json_set(data, '$.read', json('true')) WHERE account=?1 AND folder=?2",
                params![id, folder],
            )?;
            transaction.commit()?;
            Ok(Value::Null)
        }
        "empty" => {
            let deleted = reusable.with(account, password, async |connection| {
                mail::delete_forever(connection, folder, None).await
            })?;
            forget(&mut db, id, folder, deleted.iter().copied())?;
            Ok(json!({ "deleted": deleted.len() }))
        }
        "delete" => {
            let (uids, validity) = cached_uids(&db, id, folder, input)?;
            reusable.with(account, password, async |connection| {
                mail::delete_forever(connection, folder, Some((&uids, validity))).await
            })?;
            forget(&mut db, id, folder, uids)?;
            Ok(Value::Null)
        }
        "flag" => {
            let (uids, validity) = cached_uids(&db, id, folder, input)?;
            let flag = required(input, "flag")?;
            if !matches!(flag, "read" | "starred") {
                bail!("Unsupported mail flag");
            }
            let enabled = input["enabled"].as_bool().context("Invalid flag value")?;
            let transaction = db.transaction()?;
            for uid in uids {
                transaction.execute(
                    "INSERT OR REPLACE INTO pending_flags VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![id, folder, uid, validity, flag, enabled],
                )?;
                transaction.execute(
                    "UPDATE messages SET data=json_set(data, ?4, json(?5)) WHERE account=?1 AND folder=?2 AND uid=?3",
                    params![id, folder, uid, format!("$.{flag}"), enabled.to_string()],
                )?;
            }
            transaction.commit()?;
            if input["offline"] == true {
                return Ok(json!({ "queued": true }));
            }
            let outcome = reusable.with(account, password, async |connection| {
                flush_flags(&db, connection, id, folder).await
            });
            Ok(json!({
                "queued": outcome.is_err(),
                "code": outcome.as_ref().err().and_then(error_code),
            }))
        }
        "move" | "attachment" | "message_source" | "unsubscribe_headers" | "unsubscribe" => {
            let (uids, validity) = cached_uids(&db, id, folder, input)?;
            let result = reusable.with(account, password, async |connection| {
                mail::message_action(connection, command, folder, &uids, validity, input).await
            })?;
            let uid = uids[0];
            if command == "unsubscribe" {
                unsubscribe::submit(required(input, "unsubscribeUrl")?)?;
            } else if command == "move" {
                forget(&mut db, id, folder, uids)?;
            } else if command == "unsubscribe_headers" {
                db.execute(
                    "UPDATE messages SET data=json_set(data, '$.unsubscribe', json(?4))
                     WHERE account=?1 AND folder=?2 AND uid=?3 AND validity=?5",
                    params![id, folder, uid, result.to_string(), validity],
                )?;
            } else if command == "attachment" && input["index"].is_null() {
                db.execute(
                    "UPDATE messages SET data=json_set(data,
                      '$.body', ?4, '$.files', json(?5), '$.truncated', json('false'),
                      '$.calendar', ?6, '$.html', ?7, '$.bodyVersion', ?8, '$.inlineImages', json(?9),
                      '$.unsubscribe', json(?10))
                      WHERE account=?1 AND folder=?2 AND uid=?3 AND validity=?11",
                    params![
                        id,
                        folder,
                        uid,
                        result["body"].as_str(),
                        result["files"].to_string(),
                        result["calendar"].as_str(),
                        result["html"].as_str(),
                        result["bodyVersion"].as_i64(),
                        result["inlineImages"].to_string(),
                        result["unsubscribe"].to_string(),
                        validity
                    ],
                )?;
            }
            Ok(result)
        }
        _ => bail!("Unknown operation"),
    }
}

fn error_code(error: &anyhow::Error) -> Option<&'static str> {
    error
        .chain()
        .any(|cause| cause.is::<mail::SignInRejected>())
        .then_some("sign-in-rejected")
}

/// Reads one `uid` or a list of `uids` and checks them against the synced folder.
fn cached_uids(db: &Connection, id: &str, folder: &str, input: &Value) -> Result<(Vec<u32>, u32)> {
    let uids = match input["uids"].as_array() {
        Some(values) => values.iter().map(Value::as_u64).collect::<Vec<_>>(),
        None => vec![input["uid"].as_u64()],
    }
    .into_iter()
    .map(|uid| {
        uid.and_then(|uid| u32::try_from(uid).ok())
            .filter(|uid| *uid > 0)
    })
    .collect::<Option<Vec<_>>>()
    .filter(|uids| !uids.is_empty())
    .context("Invalid message ID")?;
    let mut generation = None;
    for uid in &uids {
        let validity = db
            .query_row(
                "SELECT validity FROM messages WHERE account=?1 AND folder=?2 AND uid=?3",
                params![id, folder, uid],
                |row| row.get::<_, u32>(0),
            )
            .context("Sync this folder before editing the message")?;
        if *generation.get_or_insert(validity) != validity {
            bail!("The reusable changed. Sync it before trying again.");
        }
    }
    Ok((uids, generation.context("Invalid message ID")?))
}

/// Drops messages from the offline cache once the server no longer has them in this folder.
fn forget(
    db: &mut Connection,
    id: &str,
    folder: &str,
    uids: impl IntoIterator<Item = u32>,
) -> Result<()> {
    let transaction = db.transaction()?;
    for uid in uids {
        for table in ["messages", "pending_flags"] {
            transaction.execute(
                &format!("DELETE FROM {table} WHERE account=?1 AND folder=?2 AND uid=?3"),
                params![id, folder, uid],
            )?;
        }
    }
    transaction.commit()?;
    Ok(())
}

async fn flush_flags(
    db: &Connection,
    connection: &mut mail::Connection,
    id: &str,
    folder: &str,
) -> Result<()> {
    let pending = db
        .prepare(
            "SELECT uid, validity, flag, enabled FROM pending_flags WHERE account=?1 AND folder=?2",
        )?
        .query_map(params![id, folder], |row| {
            Ok((
                row.get::<_, u32>(0)?,
                row.get::<_, u32>(1)?,
                row.get::<_, String>(2)?,
                row.get::<_, bool>(3)?,
            ))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if pending.is_empty() {
        return Ok(());
    }
    let validity = connection
        .select(folder)
        .await?
        .uid_validity
        .context("Server did not send UIDVALIDITY")?;
    for (uid, cached_validity, flag, enabled) in pending {
        if validity == cached_validity {
            mail::store_flag(connection, uid, &flag, enabled).await?;
        }
        db.execute(
            "DELETE FROM pending_flags WHERE account=?1 AND folder=?2 AND uid=?3 AND validity=?4 AND flag=?5",
            params![id, folder, uid, cached_validity, flag],
        )?;
    }
    Ok(())
}

fn watch() -> Result<()> {
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    let input: Value = serde_json::from_str(&line)?;
    let account = &input["account"];
    let password = required(&input, "password")?;
    let folder = input["folder"].as_str().unwrap_or("INBOX");
    // Closing the parent's pipe shuts down the watcher even during a blocked IDLE read.
    std::thread::spawn(|| {
        let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
        std::process::exit(0);
    });
    let mut output = io::stdout().lock();
    let mut emit = |event: &str| -> Result<()> {
        writeln!(output, "{event}")?;
        output.flush()?;
        Ok(())
    };
    let result = mail::block_on(mail::watch(account, password, folder, &mut emit));
    if let Some(code) = result.as_ref().err().and_then(error_code) {
        emit(code)?;
    }
    result
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--watch") {
        if watch().is_err() {
            std::process::exit(1);
        }
        return;
    }
    if std::env::args().nth(1).as_deref() == Some("--serve") {
        if serve().is_err() {
            std::process::exit(1);
        }
        return;
    }
    let result = (|| -> Result<Value> {
        let mut body = String::new();
        std::io::stdin().read_to_string(&mut body)?;
        run(&serde_json::from_str(&body)?, &mut mail::Reusable::new()?)
    })();
    println!("{}", respond(result));
}

fn respond(result: Result<Value>) -> Value {
    match result {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(error) => json!({
            "ok": false, "error": format!("{error:#}"), "code": error_code(&error),
        }),
    }
}

/// Answers one JSON request per line, in order, until the app closes the pipe.
fn serve() -> Result<()> {
    let mut reusable = mail::Reusable::new()?;
    let mut output = io::stdout().lock();
    for line in io::stdin().lines() {
        let result = serde_json::from_str(&line?)
            .map_err(Into::into)
            .and_then(|input| run(&input, &mut reusable));
        writeln!(output, "{}", respond(result))?;
        output.flush()?;
    }
    Ok(())
}
