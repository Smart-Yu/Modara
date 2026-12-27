use super::{encode, Info, MAX};
use std::io::{Cursor, Read};
fn unpack(src: &[u8]) -> Option<Vec<u8>> {
    let mut buf = vec![];
    if src.starts_with(&[0x1f, 0x8b]) {
        let _ = flate2::read::MultiGzDecoder::new(src)
            .take(MAX as u64)
            .read_to_end(&mut buf);
    } else if src.starts_with(&[0x28, 0xb5, 0x2f, 0xfd]) {
        let mut reader = Cursor::new(src);
        for _ in 0..32 {
            let remaining = MAX - buf.len();
            if remaining == 0 {
                break;
            }
            let Ok(dec) = ruzstd::decoding::StreamingDecoder::new(&mut reader) else {
                break;
            };
            if dec.take(remaining as u64).read_to_end(&mut buf).is_err() {
                break;
            }
            if buf.windows(4).any(|s| s == b"GLOB") {
                break;
            }
        }
    } else {
        return None;
    }
    Some(buf)
}
pub(super) fn read(data: &[u8], info: &mut Info) -> Option<()> {
    let decoded = unpack(data);
    let data = decoded.as_deref().unwrap_or(data);
    if !data.starts_with(b"BLENDER") {
        return None;
    }
    let modern = data.get(7..9)? == b"17";
    let (mut pos, head, version) = if modern {
        (17, 32, data.get(13..17)?)
    } else {
        (12, if data[7] == b'-' { 24 } else { 20 }, data.get(9..12)?)
    };
    let v = std::str::from_utf8(version).ok()?.parse::<u16>().ok()?;
    info.version = format!("{}.{}", v / 100, v % 100);
    let be = !modern && data[8] == b'V';
    let number = |p: usize| -> Option<usize> {
        let bytes = data.get(p..p + 4)?.try_into().ok()?;
        Some(if be {
            u32::from_be_bytes(bytes)
        } else {
            u32::from_le_bytes(bytes)
        } as usize)
    };
    for _ in 0..32 {
        let code = data.get(pos..pos + 4)?;
        let len = if modern {
            usize::try_from(u64::from_le_bytes(
                data.get(pos + 16..pos + 24)?.try_into().ok()?,
            ))
            .ok()?
        } else {
            number(pos + 4)?
        };
        if len > MAX {
            return None;
        }
        pos += head;
        if code == b"TEST" {
            let w = number(pos)?;
            let h = number(pos + 4)?;
            if !(1..=2048).contains(&w) || !(1..=2048).contains(&h) || len < 8 + w * h * 4 {
                return None;
            }
            let mut pixels = Vec::with_capacity(w * h * 4);
            for row in data
                .get(pos + 8..pos + 8 + w * h * 4)?
                .chunks_exact(w * 4)
                .rev()
            {
                pixels.extend_from_slice(row)
            }
            info.image = encode(w, h, &pixels);
            break;
        }
        if code == b"GLOB" || code == b"ENDB" {
            break;
        }
        pos += len;
    }
    Some(())
}
