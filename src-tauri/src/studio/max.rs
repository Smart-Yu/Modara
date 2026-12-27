//! 3ds Max may store preview data in the compound document's OLE SummaryInformation stream.
use super::{encode, image_bytes, word, Info, MAX};
use std::{io::Read, path::Path};

fn dib(bytes: &[u8]) -> Option<Vec<u8>> {
    let offset = word(bytes, 0)? as usize;
    if !(40..=124).contains(&offset) || word(bytes, 16)? != 0 {
        return None;
    }
    let w = word(bytes, 4)? as usize;
    let height = word(bytes, 8)? as i32;
    let h = height.unsigned_abs() as usize;
    if !(1..=2048).contains(&w) || !(1..=2048).contains(&h) {
        return None;
    }
    let depth = match word(bytes, 12)? {
        0x00180001 => 3,
        0x00200001 => 4,
        _ => return None,
    };
    let stride = (w * depth).next_multiple_of(4);
    let src = bytes.get(offset..offset + stride * h)?;
    let mut out = Vec::with_capacity(w * h * 4);
    for y in 0..h {
        let i = if height < 0 { y } else { h - 1 - y } * stride;
        for p in src[i..i + w * depth].chunks_exact(depth) {
            out.extend([p[2], p[1], p[0], 255])
        }
    }
    encode(w, h, &out)
}
fn text(field: &[u8]) -> Option<String> {
    let n = (word(field, 4)? as usize).min(1024);
    let value = match word(field, 0)? {
        30 => String::from_utf8_lossy(field.get(8..8 + n)?).into_owned(),
        31 => String::from_utf16_lossy(
            &field
                .get(8..8 + n * 2)?
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| u16::from_le_bytes([p[0], p[1]]))
                .collect::<Vec<_>>(),
        ),
        _ => return None,
    };
    Some(value.trim_matches(char::is_control).trim().to_string())
}
fn summary(bytes: &[u8], info: &mut Info) -> Option<()> {
    if bytes.get(..2)? != [0xfe, 0xff] || word(bytes, 28)? == 0 {
        return None;
    }
    let offset = word(bytes, 44)? as usize;
    let section = bytes.get(offset..)?;
    let section = section.get(..word(section, 0)? as usize)?;
    let count = word(section, 4)? as usize;
    if count > 512 {
        return None;
    }
    for i in 0..count {
        let tag = word(section, 8 + i * 8)?;
        let start = word(section, 12 + i * 8)? as usize;
        let Some(field) = section.get(start..) else {
            continue;
        };
        match tag {
            2 => info.title = text(field).unwrap_or_default(),
            4 => info.author = text(field).unwrap_or_default(),
            18 => info.application = text(field).unwrap_or_default(),
            17 if word(field, 0) == Some(71) => {
                let size = (word(field, 4)? as usize).min(MAX);
                let data = field.get(8..8 + size)?;
                for n in [8, 4, 0] {
                    if let Some(b) = data.get(n..) {
                        if let Some(img) = dib(b).or_else(|| image_bytes(b)) {
                            info.image = Some(img);
                            break;
                        }
                    }
                }
            }
            _ => {}
        }
    }
    Some(())
}
pub(super) fn read(path: &Path, info: &mut Info) -> Option<()> {
    let mut file = cfb::open(path).ok()?;
    let mut contents = Vec::new();
    file.open_stream("/\u{5}SummaryInformation")
        .ok()?
        .take(MAX as u64)
        .read_to_end(&mut contents)
        .ok()?;
    summary(&contents, info)
}
