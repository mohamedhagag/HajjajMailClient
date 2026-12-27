mod dav;
mod mail;
mod outbox;
mod unsubscribe;

use anyhow::{Context, Result, bail};
use rusqlite::{Connection, params};
use serde_json::{Value, json};
use std::io::{self, Read, Write};

fn required<'a>(value: &'a Value, key: &str) -> Result<&'a str> {
    value[key]
        .as_str()
        .filter(|s| !s.trim().is_empty())
        .with_context(|| format!("{key} is required"))
}

fn cache(db: &Connection, account: &str, folder: &str) -> Result<Value> {
    let mut statement = db.prepare(
        "SELECT CASE WHEN json_type(data, '$.inlineImages') = 'object'
                     THEN json_remove(json_set(data, '$.inlineImagesCached', json('true')), '$.inlineImages')
                     ELSE data END
          FROM messages WHERE account=?1 AND folder=?2 ORDER BY uid DESC LIMIT 500",
    )?;
    let rows = statement.query_map(params![account, folder], |row| row.get::<_, String>(0))?;
    let messages = rows
        .map(|row| Ok(serde_json::from_str::<Value>(&row?)?))
        .collect::<Result<Vec<_>>>()?;
    Ok(json!(messages))
}

fn run(input: &Value) -> Result<Value> {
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
        return mail::folders(
            account,
            password,
            input["checkStatus"].as_bool().unwrap_or(false),
        );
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
                params![id, folder, input["uid"].as_u64(), required(input, "messageId")?],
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
            flush_flags(&db, account, password, id, folder)?;
            let (validity, live_uids, messages) = mail::sync(
                account,
                password,
                folder,
                &db,
                input["limit"].as_u64().unwrap_or(100).clamp(100, 500) as usize,
            )?;
            let transaction = db.transaction()?;
            transaction.execute(
                "DELETE FROM messages WHERE account=?1 AND folder=?2 AND validity<>?3",
                params![id, folder, validity],
            )?;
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
            for message in messages {
                transaction.execute(
                    "INSERT OR REPLACE INTO messages VALUES (?1, ?2, ?3, ?4, ?5)",
                    params![
                        id,
                        folder,
                        message["uid"].as_u64(),
                        validity,
                        message.to_string()
                    ],
                )?;
            }
            transaction.commit()?;
            cache(&db, id, folder)
        }
        "flag"
        | "move"
        | "attachment"
        | "message_source"
        | "unsubscribe_headers"
        | "unsubscribe" => {
            let uid = input["uid"]
                .as_u64()
                .and_then(|n| u32::try_from(n).ok())
                .filter(|n| *n > 0)
                .context("Invalid message ID")?;
            let validity = db
                .query_row(
                    "SELECT validity FROM messages WHERE account=?1 AND folder=?2 AND uid=?3",
                    params![id, folder, uid],
                    |row| row.get::<_, u32>(0),
                )
                .context("Sync this folder before editing the message")?;
            if command == "flag" {
                let flag = required(input, "flag")?;
                if !matches!(flag, "read" | "starred") {
                    bail!("Unsupported mail flag");
                }
                let enabled = input["enabled"].as_bool().context("Invalid flag value")?;
                let transaction = db.transaction()?;
                transaction.execute(
                    "INSERT OR REPLACE INTO pending_flags VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
                    params![id, folder, uid, validity, flag, enabled],
                )?;
                transaction.execute(
                    "UPDATE messages SET data=json_set(data, ?4, json(?5)) WHERE account=?1 AND folder=?2 AND uid=?3",
                    params![id, folder, uid, format!("$.{flag}"), enabled.to_string()],
                )?;
                transaction.commit()?;
                let queued = flush_flags(&db, account, password, id, folder).is_err();
                return Ok(json!({"queued":queued}));
            }
            let result =
                mail::message_action(command, account, password, folder, uid, validity, input)?;
            if command == "unsubscribe_headers" {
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
                        result["bodyVersion"].as_u64(),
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

fn flush_flags(
    db: &Connection,
    account: &Value,
    password: &str,
    id: &str,
    folder: &str,
) -> Result<()> {
    let mut statement = db.prepare(
        "SELECT uid, validity, flag, enabled FROM pending_flags WHERE account=?1 AND folder=?2",
    )?;
    let pending = statement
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
    let mut connection = mail::session(account, password)?;
    let validity = connection
        .select(folder)?
        .uid_validity
        .context("Server did not send UIDVALIDITY")?;
    for (uid, cached_validity, flag, enabled) in pending {
        if validity == cached_validity {
            mail::store_flag(&mut connection, uid, &flag, enabled)?;
        }
        db.execute(
            "DELETE FROM pending_flags WHERE account=?1 AND folder=?2 AND uid=?3 AND validity=?4 AND flag=?5",
            params![id,folder,uid,cached_validity,flag],
        )?;
    }
    Ok(())
}

fn watch_inbox() -> Result<()> {
    let mut line = String::new();
    io::stdin().read_line(&mut line)?;
    let input: Value = serde_json::from_str(&line)?;
    let account = &input["account"];
    let password = required(&input, "password")?;
    // Closing the parent's pipe shuts down the watcher even during a blocked IDLE read.
    std::thread::spawn(|| {
        let _ = io::copy(&mut io::stdin().lock(), &mut io::sink());
        std::process::exit(0);
    });
    let mut output = io::stdout().lock();
    mail::watch_inbox(account, password, |event| {
        writeln!(output, "{event}")?;
        output.flush()?;
        Ok(())
    })
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--watch-inbox") {
        if watch_inbox().is_err() {
            std::process::exit(1);
        }
        return;
    }
    let result = (|| -> Result<Value> {
        let mut body = String::new();
        std::io::stdin().read_to_string(&mut body)?;
        run(&serde_json::from_str(&body)?)
    })();
    let output = match result {
        Ok(data) => json!({ "ok": true, "data": data }),
        Err(error) => json!({ "ok": false, "error": format!("{error:#}") }),
    };
    println!("{output}");
}
