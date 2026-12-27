use crate::{mail, required};
use anyhow::{Result, bail};
use rusqlite::{Connection, params};
use serde_json::{Value, json};

fn timestamp() -> i64 {
    jiff::Timestamp::now().as_second()
}

pub fn execute(command: &str, input: &Value) -> Result<Value> {
    let mut db = Connection::open(required(input, "db")?)?;
    db.busy_timeout(std::time::Duration::from_secs(5))?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS send_queue (
          id TEXT PRIMARY KEY, account TEXT NOT NULL, draft TEXT NOT NULL, status TEXT NOT NULL,
          created INTEGER NOT NULL, next_attempt INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
          error TEXT NOT NULL DEFAULT ''
        );",
    )?;
    let now = timestamp();
    match command {
        "outbox_recover" => {
            db.execute("UPDATE send_queue SET status='uncertain',error='The app closed before delivery could be confirmed.' WHERE status='sending'", [])?;
        }
        "outbox_enqueue" | "outbox_batch" => {
            let account = &input["account"];
            let single = [input.clone()];
            let entries = if command == "outbox_batch" {
                input["entries"]
                    .as_array()
                    .map(Vec::as_slice)
                    .filter(|entries| !entries.is_empty() && entries.len() <= 10)
                    .ok_or_else(|| anyhow::anyhow!("Invalid message batch"))?
            } else {
                &single[..]
            };
            let transaction = db.transaction()?;
            for entry in entries {
                let id = queue_id(entry)?;
                let draft = &entry["draft"];
                let msg_id = format!("<{id}@hajjaj-mail.local>");
                mail::build_message(account, draft, Some(msg_id))?;
                transaction.execute(
                    "INSERT INTO send_queue(id,account,draft,status,created,next_attempt) VALUES (?1,?2,?3,'pending',?4,?4) ON CONFLICT(id) DO NOTHING",
                    params![id, required(account,"id")?,draft.to_string(),now],
                )?;
            }
            transaction.commit()?;
        }
        "outbox_list" | "outbox_due" => {
            let mut statement = db.prepare(
                "SELECT id, account, status, created, attempts, error, json_extract(draft,'$.to'), json_extract(draft,'$.subject')
                 FROM send_queue WHERE status <> 'sent' AND (?1=0 OR (status='pending' AND next_attempt<=?2)) ORDER BY created,id",
            )?;
            let rows = statement.query_map(params![command=="outbox_due",now], |row| {
                let created: i64 = row.get(3)?;
                Ok(json!({
                    "id":row.get::<_,String>(0)?, "accountId":row.get::<_,String>(1)?,
                    "status":row.get::<_,String>(2)?, "date":jiff::Timestamp::from_second(created).ok().map(|date|date.to_string()),
                    "attempts":row.get::<_,u32>(4)?, "error":row.get::<_,String>(5)?,
                    "to":row.get::<_,Option<String>>(6)?.unwrap_or_default(), "subject":row.get::<_,Option<String>>(7)?.unwrap_or_default()
                }))
            })?.collect::<rusqlite::Result<Vec<_>>>()?;
            return Ok(json!(rows));
        }
        "outbox_retry" | "outbox_cancel" => {
            let id = queue_id(input)?;
            let changed = if command == "outbox_retry" {
                db.execute("UPDATE send_queue SET status='pending',next_attempt=?2,error='' WHERE id=?1 AND status IN ('pending','failed','uncertain') AND (status<>'uncertain' OR ?3=1)", params![id,now,input["confirmed"].as_bool().unwrap_or(false)])?
            } else {
                db.execute("UPDATE send_queue SET status='sent',draft='{}',error='' WHERE id=?1 AND status IN ('pending','failed','uncertain')", [id])?
            };
            if changed == 0 {
                bail!("This message is sending, already finished, or needs confirmation.");
            }
        }
        "outbox_defer" => {
            db.execute("UPDATE send_queue SET next_attempt=?2,error=?3,status=?4 WHERE id=?1 AND status='pending'",
                params![queue_id(input)?,now+60,required(input,"error")?,if input["blocked"]==true {"failed"} else {"pending"}])?;
        }
        "outbox_attempt" => {
            let id = queue_id(input)?;
            let account = &input["account"];
            let account_id = required(account, "id")?;
            let transaction =
                db.transaction_with_behavior(rusqlite::TransactionBehavior::Immediate)?;
            let changed = transaction.execute(
                "UPDATE send_queue SET status='sending',attempts=attempts+1,error='' WHERE id=?1 AND account=?2 AND status='pending' AND next_attempt<=?3",
                params![id,account_id,now],
            )?;
            if changed == 0 {
                return Ok(Value::Null);
            }
            let (draft, attempts): (String, u32) = transaction.query_row(
                "SELECT draft,attempts FROM send_queue WHERE id=?1",
                [id],
                |row| Ok((row.get(0)?, row.get(1)?)),
            )?;
            transaction.commit()?;
            let message = serde_json::from_str(&draft)
                .map_err(anyhow::Error::from)
                .and_then(|draft| {
                    mail::build_message(account, &draft, Some(format!("<{id}@hajjaj-mail.local>")))
                });
            let credential = input["password"].as_str().unwrap_or_default();
            let outcome = match message {
                Ok(message) => {
                    match mail::deliver(account, credential, &message) {
                        Ok(()) => {
                            db.execute("UPDATE send_queue SET status='sent',draft='{}',error='' WHERE id=?1",[id])?;
                            return Ok(
                                json!({"sent":true,"sentCopySaved":mail::save_sent(account,credential,&message)}),
                            );
                        }
                        Err(error) => error,
                    }
                }
                Err(error) => mail::SubmissionError {
                    state: "failed",
                    message: error.to_string(),
                },
            };
            let delay = 15 * (1_i64 << attempts.min(6));
            db.execute("UPDATE send_queue SET status=?2,error=?3,next_attempt=?4 WHERE id=?1 AND status='sending'",
                params![id,outcome.state,outcome.message,timestamp()+delay])?;
        }
        "outbox_interrupted" => {
            db.execute("UPDATE send_queue SET status='uncertain',error='Delivery could not be confirmed. Check Sent before retrying.' WHERE id=?1 AND status='sending'",[queue_id(input)?])?;
        }
        _ => bail!("Unknown outbox operation"),
    }
    Ok(Value::Null)
}

fn queue_id(input: &Value) -> Result<&str> {
    let id = required(input, "id")?;
    if id.len() > 96 || !id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        bail!("Invalid outbox identifier");
    }
    Ok(id)
}
