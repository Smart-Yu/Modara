use super::*;
use std::io::Write;
struct Fixture(PathBuf);
impl Fixture {
    fn new() -> Self {
        let id = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let p = std::env::temp_dir().join(format!("modara-{id}-{:?}", std::thread::current().id()));
        fs::create_dir(&p).unwrap();
        Self(p)
    }
}
impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}
#[test]
fn compressed_and_both_blender_headers_are_read_without_running_blender() {
    let p = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .unwrap()
        .join("assets/studio/RedKnight.blend");
    assert_eq!(read_info(&p).unwrap().version, "4.5");
    let mut data = b"BLENDER17-01v0503TEST".to_vec();
    data.extend([0; 12]);
    data.extend(12u64.to_le_bytes());
    data.extend(1u64.to_le_bytes());
    data.extend(1u32.to_le_bytes());
    data.extend(1u32.to_le_bytes());
    data.extend([123, 0, 44, 255]);
    let s = Fixture::new();
    let path = s.0.join("项目.blend");
    fs::write(&path, &data).unwrap();
    let info = read_info(&path).unwrap();
    assert_eq!(info.version, "5.3");
    assert!(info.image.unwrap().starts_with(b"\x89PNG"));
    data[49..53].copy_from_slice(&i32::MAX.to_le_bytes());
    fs::write(&path, &data).unwrap();
    assert!(read_info(&path).unwrap().image.is_none());
}
#[test]
fn reads_max_summary_dib_and_author_in_compound_file() {
    let s = Fixture::new();
    let path = s.0.join("Scene.max");
    let mut props = vec![0u8; 48 + 24];
    for (at, value) in [
        (28, 1u32),
        (44, 48),
        (48, 104),
        (52, 2),
        (56, 4),
        (60, 24),
        (64, 17),
        (68, 44),
    ] {
        props[at..at + 4].copy_from_slice(&value.to_le_bytes())
    }
    props[0] = 0xfe;
    props[1] = 0xff;
    props.extend(30u32.to_le_bytes());
    props.extend(5u32.to_le_bytes());
    props.extend(b"Lane\0");
    props.extend([0; 7]);
    for value in [
        71u32,
        52,
        u32::MAX,
        8,
        40,
        1,
        1,
        0x00180001,
        0,
        4,
        0,
        0,
        0,
        0,
        0x0000ff00,
    ] {
        props.extend(value.to_le_bytes())
    }
    {
        let mut file = cfb::create(&path).unwrap();
        file.create_stream("/\u{5}SummaryInformation")
            .unwrap()
            .write_all(&props)
            .unwrap();
    }
    let info = read_info(&path).unwrap();
    assert_eq!(info.author, "Lane");
    assert!(info.image.unwrap().starts_with(b"\x89PNG"));
    assert_eq!(info.source, "内嵌缩略图");
}
#[test]
fn maya_binary_preview_requires_a_real_local_companion_and_version() {
    let s = Fixture::new();
    let path = s.0.join("Actor.mb");
    fs::write(&path, b"FOR4\0\0\0\x1cMayaVERS\0\0\0\x052025\0").unwrap();
    let info = read_info(&path).unwrap();
    assert_eq!(info.version, "2025");
    assert!(info.image.is_none());
    fs::write(
        s.0.join("Actor.preview.png"),
        include_bytes!("../../icons/forma-16.png"),
    )
    .unwrap();
    let info = read_info(&path).unwrap();
    assert!(info.image.is_some());
    assert_eq!(info.source, "相邻预览图");
}
#[test]
fn malformed_containers_never_execute_or_read_unrelated_files() {
    let s = Fixture::new();
    for name in ["Broken.max", "Broken.blend", "Broken.mb"] {
        let path = s.0.join(name);
        fs::write(&path, b"BLENDER17-01v0503TEST\xff\xff").unwrap();
        assert!(read_info(&path).unwrap().image.is_none());
    }
}
