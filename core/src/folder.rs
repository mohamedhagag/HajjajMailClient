use async_imap::types::NameAttribute;
use base64::{
    Engine,
    alphabet::IMAP_MUTF7,
    engine::{DecodePaddingMode, GeneralPurpose, GeneralPurposeConfig},
};
use std::borrow::Cow;

const MUTF7: GeneralPurpose = GeneralPurpose::new(
    &IMAP_MUTF7,
    GeneralPurposeConfig::new()
        .with_encode_padding(false)
        .with_decode_padding_mode(DecodePaddingMode::RequireNone)
        .with_decode_allow_trailing_bits(true),
);

/// Decodes an IMAP modified UTF-7 mailbox name (RFC 3501, section 5.1.3) for display.
/// Names that are not valid modified UTF-7 are shown exactly as the server sent them.
pub fn decode(name: &str) -> Cow<'_, str> {
    if !name.contains('&') {
        return Cow::Borrowed(name);
    }
    let decoded = || {
        let mut output = String::with_capacity(name.len());
        let mut rest = name;
        while let Some((plain, tail)) = rest.split_once('&') {
            output.push_str(plain);
            let (encoded, tail) = tail.split_once('-')?;
            if encoded.is_empty() {
                output.push('&');
            } else {
                let bytes = MUTF7.decode(encoded).ok()?;
                if bytes.len() % 2 != 0 {
                    return None;
                }
                let units = bytes
                    .as_chunks::<2>()
                    .0
                    .iter()
                    .map(|pair| u16::from_be_bytes([pair[0], pair[1]]))
                    .collect::<Vec<_>>();
                output.push_str(&String::from_utf16(&units).ok()?);
            }
            rest = tail;
        }
        output.push_str(rest);
        Some(output)
    };
    decoded().map_or(Cow::Borrowed(name), Cow::Owned)
}

/// Encodes a folder name typed by a person. ASCII input is kept as is because it may
/// already be the server's own spelling.
pub fn encode(name: &str) -> Cow<'_, str> {
    if name.is_ascii() {
        return Cow::Borrowed(name);
    }
    let mut output = String::new();
    let mut pending: Vec<u8> = Vec::new();
    let flush = |pending: &mut Vec<u8>, output: &mut String| {
        if !pending.is_empty() {
            output.push('&');
            output.push_str(&MUTF7.encode(&pending));
            output.push('-');
            pending.clear();
        }
    };
    for ch in name.chars() {
        if (' '..='~').contains(&ch) {
            flush(&mut pending, &mut output);
            output.push(ch);
            if ch == '&' {
                output.push('-');
            }
        } else {
            for unit in ch.encode_utf16(&mut [0; 2]) {
                pending.extend_from_slice(&unit.to_be_bytes());
            }
        }
    }
    flush(&mut pending, &mut output);
    Cow::Owned(output)
}

pub fn attribute(attribute: &NameAttribute<'_>) -> String {
    match attribute {
        NameAttribute::Extension(value) => value.to_string(),
        system => format!("\\{system:?}"),
    }
}

/// Whether permanent deletion is allowed here. Only spam and trash folders qualify.
pub fn is_disposable(name: &str, delimiter: Option<&str>, attributes: &[String]) -> bool {
    let roles = attributes
        .iter()
        .map(|value| value.trim_start_matches('\\').to_ascii_lowercase())
        .collect::<Vec<_>>();
    if roles.iter().any(|role| role == "junk" || role == "trash") {
        return true;
    }
    // A folder the server assigned another purpose is never disposable.
    if roles.iter().any(|role| {
        matches!(
            role.as_str(),
            "all" | "archive" | "drafts" | "flagged" | "important" | "sent"
        )
    }) {
        return false;
    }
    let decoded = decode(name);
    let leaf = delimiter
        .filter(|value| !value.is_empty())
        .and_then(|value| decoded.rsplit(value).next())
        .unwrap_or(&decoded)
        .to_lowercase();
    matches!(
        leaf.as_str(),
        "spam"
            | "junk"
            | "junk e-mail"
            | "junk email"
            | "junk mail"
            | "bulk mail"
            | "trash"
            | "deleted items"
            | "deleted messages"
    )
}

/// Compresses message UIDs into IMAP sequence sets short enough for one command line.
pub fn uid_sets(uids: impl IntoIterator<Item = u32>) -> Vec<String> {
    let mut uids = uids.into_iter().collect::<Vec<_>>();
    uids.sort_unstable();
    uids.dedup();
    let mut ranges: Vec<(u32, u32)> = Vec::new();
    for uid in uids {
        match ranges.last_mut() {
            Some((_, end)) if *end + 1 == uid => *end = uid,
            _ => ranges.push((uid, uid)),
        }
    }
    ranges
        .chunks(200)
        .map(|chunk| {
            chunk
                .iter()
                .map(|(start, end)| {
                    if start == end {
                        start.to_string()
                    } else {
                        format!("{start}:{end}")
                    }
                })
                .collect::<Vec<_>>()
                .join(",")
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folder_names_round_trip() {
        for (encoded, plain) in [
            ("&BicGRAYxBjMGJwYmBkQ-", "الرسائل"),
            ("~peter/mail/&U,BTFw-/&ZeVnLIqe-", "~peter/mail/台北/日本語"),
            ("&2D3cSw-", "👋"),
        ] {
            assert_eq!(decode(encoded), plain);
            assert_eq!(encode(plain), encoded);
        }
        assert_eq!(decode("R&-D"), "R&D");
        assert_eq!(encode("R&D é"), "R&-D &AOk-");
        assert_eq!(encode("INBOX.Sent"), "INBOX.Sent");
        for invalid in ["R&D", "&A-", "&2D0-", "&!!-"] {
            assert_eq!(decode(invalid), invalid);
        }
    }

    #[test]
    fn only_spam_and_trash_are_disposable() {
        let none: &[String] = &[];
        let role = |value: &str| vec![value.to_owned()];
        assert!(is_disposable("[Gmail]/Bin", Some("/"), &role("\\Trash")));
        assert!(is_disposable(
            "&BicGRAYoBjEGSgYv-",
            Some("/"),
            &role("\\Junk")
        ));
        assert!(is_disposable("INBOX.Trash", Some("."), none));
        assert!(is_disposable("Deleted Items", Some("/"), none));
        assert!(!is_disposable("INBOX", Some("/"), none));
        assert!(!is_disposable("Trash/Receipts", Some("/"), none));
        assert!(!is_disposable("Archive", Some("/"), none));
        assert!(!is_disposable("Trash", Some("/"), &role("\\Archive")));
    }

    #[test]
    fn uid_sets_use_ranges_and_stay_short() {
        assert_eq!(uid_sets([5, 1, 2, 3, 3, 9]), ["1:3,5,9"]);
        assert!(uid_sets([]).is_empty());
        let sparse = uid_sets((0..1000).map(|value| value * 2 + 1));
        assert_eq!(sparse.len(), 5);
    }
}
