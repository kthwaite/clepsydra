use crate::DictionaryError;
use flate2::read::MultiGzDecoder;
use std::collections::VecDeque;
use std::fs::File;
use std::io::{BufReader, Read};
use std::path::{Component, Path, PathBuf};

const MAX_SEARCH_DEPTH: usize = 6;
const IFO_HEADER: &str = "StarDict's dict ifo file";

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StarDictMeta {
    pub bookname: String,
    pub wordcount: usize,
    pub idxoffsetbits: u8,
    pub sametypesequence: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawStarDictRecord {
    pub headword: String,
    pub text: String,
    pub is_html: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RawStarDictData {
    pub meta: StarDictMeta,
    pub records: Vec<RawStarDictRecord>,
    pub synonyms: Vec<(String, usize)>,
}

struct IdxEntry {
    headword: String,
    offset: usize,
    size: usize,
}

/// Reads an uncompressed or compressed StarDict dictionary directory (walking up to 6 levels deep to find `*.ifo`).
pub fn read_stardict_dir(dir: &Path) -> Result<RawStarDictData, DictionaryError> {
    let ifo_path = find_file_with_ext(dir, &[".ifo"])?.ok_or_else(|| {
        DictionaryError::InvalidStarDict(format!("no .ifo file found in {}", dir.display()))
    })?;
    let ifo_dir = ifo_path.parent().unwrap_or(dir);
    let stem = ifo_path
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or_default();

    let ifo_text = std::fs::read_to_string(&ifo_path)?;
    let meta = parse_ifo(&ifo_text)?;

    let idx_path = find_sibling(ifo_dir, stem, &[".idx", ".idx.gz"])?.ok_or_else(|| {
        DictionaryError::InvalidStarDict(format!(
            "no .idx or .idx.gz file found for {}",
            ifo_path.display()
        ))
    })?;
    let dict_path = find_sibling(ifo_dir, stem, &[".dict.dz", ".dict"])?.ok_or_else(|| {
        DictionaryError::InvalidStarDict(format!(
            "no .dict or .dict.dz file found for {}",
            ifo_path.display()
        ))
    })?;
    let syn_path = find_sibling(ifo_dir, stem, &[".syn"])?;

    let idx_bytes = decompress_if_gz(&idx_path)?;
    let dict_bytes = decompress_if_gz(&dict_path)?;
    let idx_entries = parse_idx(&idx_bytes, meta.idxoffsetbits)?;

    let mut records = Vec::with_capacity(idx_entries.len());
    for entry in idx_entries {
        let end = entry.offset.checked_add(entry.size).ok_or_else(|| {
            DictionaryError::InvalidStarDict(format!(
                "offset+size overflow for headword '{}'",
                entry.headword
            ))
        })?;
        if end > dict_bytes.len() {
            return Err(DictionaryError::InvalidStarDict(format!(
                "entry '{}' spans [{}..{}), outside .dict length {}",
                entry.headword,
                entry.offset,
                end,
                dict_bytes.len()
            )));
        }
        let slice = &dict_bytes[entry.offset..end];
        let (text, is_html) = decode_payload(slice, meta.sametypesequence.as_deref())?;
        records.push(RawStarDictRecord {
            headword: entry.headword,
            text,
            is_html,
        });
    }

    let synonyms = match syn_path {
        Some(path) => {
            let syn_bytes = decompress_if_gz(&path)?;
            parse_syn(&syn_bytes, records.len())?
        }
        None => Vec::new(),
    };

    Ok(RawStarDictData {
        meta,
        records,
        synonyms,
    })
}

/// Reads a StarDict package from a directory, `.tar.gz`/`.tgz` archive, or `.zip` archive.
pub fn read_stardict_source(path: &Path) -> Result<RawStarDictData, DictionaryError> {
    if !path.exists() {
        return Err(DictionaryError::Io(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            format!("StarDict source not found: {}", path.display()),
        )));
    }
    if path.is_dir() {
        return read_stardict_dir(path);
    }

    let name = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();

    if name.ends_with(".tar.gz") || name.ends_with(".tgz") {
        let tmp = tempfile::tempdir()?;
        extract_tar_gz(path, tmp.path())?;
        read_stardict_dir(tmp.path())
    } else if name.ends_with(".zip") {
        let tmp = tempfile::tempdir()?;
        extract_zip(path, tmp.path())?;
        read_stardict_dir(tmp.path())
    } else {
        Err(DictionaryError::InvalidArchive(format!(
            "unsupported StarDict archive format: {}",
            path.display()
        )))
    }
}

fn is_ignored_entry(name: &str) -> bool {
    name == "__MACOSX" || name.starts_with("._")
}

fn has_any_ext(path: &Path, exts: &[&str]) -> bool {
    let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
        return false;
    };
    if is_ignored_entry(name) {
        return false;
    }
    let lower = name.to_ascii_lowercase();
    exts.iter().any(|ext| lower.ends_with(ext))
}

fn sorted_dir_entries(dir: &Path) -> Result<Vec<std::fs::DirEntry>, DictionaryError> {
    let mut entries: Vec<_> = std::fs::read_dir(dir)?.collect::<Result<Vec<_>, _>>()?;
    entries.sort_by_key(|e| e.path());
    Ok(entries)
}

fn find_file_with_ext(root: &Path, exts: &[&str]) -> Result<Option<PathBuf>, DictionaryError> {
    let mut queue = VecDeque::new();
    queue.push_back((root.to_path_buf(), 0usize));

    while let Some((dir, depth)) = queue.pop_front() {
        let mut subdirs = Vec::new();
        for entry in sorted_dir_entries(&dir)? {
            let file_name = entry.file_name();
            if let Some(name) = file_name.to_str()
                && is_ignored_entry(name)
            {
                continue;
            }
            let file_type = entry.file_type()?;
            let path = entry.path();
            if file_type.is_file() {
                if has_any_ext(&path, exts) {
                    return Ok(Some(path));
                }
            } else if file_type.is_dir() && depth < MAX_SEARCH_DEPTH {
                subdirs.push(path);
            }
        }
        for subdir in subdirs {
            queue.push_back((subdir, depth + 1));
        }
    }
    Ok(None)
}

fn find_sibling(dir: &Path, stem: &str, exts: &[&str]) -> Result<Option<PathBuf>, DictionaryError> {
    for ext in exts {
        let candidate = dir.join(format!("{stem}{ext}"));
        if candidate.is_file() {
            return Ok(Some(candidate));
        }
    }
    for entry in sorted_dir_entries(dir)? {
        if entry.file_type()?.is_file() && has_any_ext(&entry.path(), exts) {
            return Ok(Some(entry.path()));
        }
    }
    Ok(None)
}

fn parse_ifo(text: &str) -> Result<StarDictMeta, DictionaryError> {
    let trimmed = text.strip_prefix('\u{feff}').unwrap_or(text);
    let mut lines = trimmed
        .lines()
        .map(|l| l.trim_end_matches('\r'))
        .filter(|l| !l.trim().is_empty());

    let Some(header) = lines.next() else {
        return Err(DictionaryError::InvalidStarDict("empty .ifo file".into()));
    };
    if header.trim() != IFO_HEADER {
        return Err(DictionaryError::InvalidStarDict(format!(
            "invalid .ifo header: '{header}'"
        )));
    }

    let mut bookname: Option<String> = None;
    let mut wordcount: Option<usize> = None;
    let mut idxoffsetbits: u8 = 32;
    let mut sametypesequence: Option<String> = None;

    for line in lines {
        let Some((key, val)) = line.split_once('=') else {
            continue;
        };
        let key = key.trim();
        let val = val.trim();
        match key {
            "bookname" => bookname = Some(val.to_string()),
            "wordcount" => {
                wordcount = Some(val.parse::<usize>().map_err(|e| {
                    DictionaryError::InvalidStarDict(format!("invalid wordcount '{val}': {e}"))
                })?);
            }
            "idxoffsetbits" => {
                let bits = val.parse::<u8>().map_err(|e| {
                    DictionaryError::InvalidStarDict(format!("invalid idxoffsetbits '{val}': {e}"))
                })?;
                if bits != 32 && bits != 64 {
                    return Err(DictionaryError::InvalidStarDict(format!(
                        "unsupported idxoffsetbits {bits}; expected 32 or 64"
                    )));
                }
                idxoffsetbits = bits;
            }
            "sametypesequence" => {
                sametypesequence = (!val.is_empty()).then(|| val.to_string());
            }
            _ => {}
        }
    }

    let bookname = bookname
        .ok_or_else(|| DictionaryError::InvalidStarDict("missing bookname in .ifo".into()))?;
    let wordcount = wordcount
        .ok_or_else(|| DictionaryError::InvalidStarDict("missing wordcount in .ifo".into()))?;

    Ok(StarDictMeta {
        bookname,
        wordcount,
        idxoffsetbits,
        sametypesequence,
    })
}

fn decompress_if_gz(path: &Path) -> Result<Vec<u8>, DictionaryError> {
    let lower = path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or_default()
        .to_ascii_lowercase();
    if lower.ends_with(".dz") || lower.ends_with(".gz") {
        let file = File::open(path)?;
        let mut decoder = MultiGzDecoder::new(BufReader::new(file));
        let mut out = Vec::new();
        decoder.read_to_end(&mut out)?;
        Ok(out)
    } else {
        Ok(std::fs::read(path)?)
    }
}

fn parse_idx(bytes: &[u8], offset_bits: u8) -> Result<Vec<IdxEntry>, DictionaryError> {
    let offset_len = match offset_bits {
        32 => 4usize,
        64 => 8usize,
        other => {
            return Err(DictionaryError::InvalidStarDict(format!(
                "unsupported idxoffsetbits: {other}"
            )));
        }
    };

    let mut entries = Vec::new();
    let mut pos = 0usize;
    while pos < bytes.len() {
        let nul_rel = bytes[pos..].iter().position(|&b| b == 0).ok_or_else(|| {
            DictionaryError::InvalidStarDict("unterminated headword in .idx".into())
        })?;
        let headword = std::str::from_utf8(&bytes[pos..pos + nul_rel])
            .map_err(|e| {
                DictionaryError::InvalidStarDict(format!("invalid UTF-8 headword in .idx: {e}"))
            })?
            .to_string();
        pos += nul_rel + 1;

        if pos + offset_len + 4 > bytes.len() {
            return Err(DictionaryError::InvalidStarDict(format!(
                "truncated offset/size for '{headword}' in .idx"
            )));
        }

        let offset = if offset_bits == 64 {
            let raw = u64::from_be_bytes(bytes[pos..pos + 8].try_into().unwrap());
            usize::try_from(raw).map_err(|_| {
                DictionaryError::InvalidStarDict("64-bit offset overflows usize".into())
            })?
        } else {
            u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize
        };
        pos += offset_len;

        let size = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
        pos += 4;

        entries.push(IdxEntry {
            headword,
            offset,
            size,
        });
    }
    Ok(entries)
}

fn decode_text_field(
    type_byte: u8,
    bytes: &[u8],
) -> Result<(Option<String>, bool), DictionaryError> {
    if type_byte.is_ascii_uppercase() {
        // Uppercase StarDict types (`W`, `P`, `X`) hold binary payloads, not text.
        return Ok((None, false));
    }
    let text = if type_byte == b'l' {
        String::from_utf8_lossy(bytes).into_owned()
    } else {
        std::str::from_utf8(bytes)
            .map_err(|e| {
                DictionaryError::InvalidStarDict(format!(
                    "invalid UTF-8 in dictionary payload: {e}"
                ))
            })?
            .to_string()
    };
    Ok((Some(text), type_byte == b'h'))
}

fn read_u32_be(slice: &[u8], cursor: usize) -> Result<usize, DictionaryError> {
    let end = cursor
        .checked_add(4)
        .ok_or_else(|| DictionaryError::InvalidStarDict("payload length prefix overflow".into()))?;
    if end > slice.len() {
        return Err(DictionaryError::InvalidStarDict(
            "truncated 4-byte binary field length in payload".into(),
        ));
    }
    Ok(u32::from_be_bytes(slice[cursor..end].try_into().unwrap()) as usize)
}

fn read_delimited_field<'a>(
    slice: &'a [u8],
    cursor: &mut usize,
    type_byte: u8,
) -> Result<&'a [u8], DictionaryError> {
    if type_byte.is_ascii_uppercase() {
        let len = read_u32_be(slice, *cursor)?;
        *cursor += 4;
        let end = cursor
            .checked_add(len)
            .ok_or_else(|| DictionaryError::InvalidStarDict("binary field size overflow".into()))?;
        if end > slice.len() {
            return Err(DictionaryError::InvalidStarDict(
                "truncated binary field in dictionary payload".into(),
            ));
        }
        let field = &slice[*cursor..end];
        *cursor = end;
        Ok(field)
    } else {
        let nul_rel = slice[*cursor..]
            .iter()
            .position(|&b| b == 0)
            .ok_or_else(|| {
                DictionaryError::InvalidStarDict(
                    "missing NUL terminator in dictionary payload".into(),
                )
            })?;
        let field = &slice[*cursor..*cursor + nul_rel];
        *cursor += nul_rel + 1;
        Ok(field)
    }
}

fn decode_payload(
    slice: &[u8],
    sametypesequence: Option<&str>,
) -> Result<(String, bool), DictionaryError> {
    let mut parts = Vec::new();
    let mut is_html = false;
    let mut cursor = 0usize;

    match sametypesequence {
        Some(seq) if !seq.is_empty() => {
            let seq_bytes = seq.as_bytes();
            for (idx, &type_byte) in seq_bytes.iter().enumerate() {
                let is_last = idx + 1 == seq_bytes.len();
                let field_bytes = if is_last {
                    let tail = &slice[cursor..];
                    cursor = slice.len();
                    tail
                } else {
                    read_delimited_field(slice, &mut cursor, type_byte)?
                };

                let (text, field_html) = decode_text_field(type_byte, field_bytes)?;
                if let Some(t) = text {
                    parts.push(t);
                }
                is_html |= field_html;
            }
        }
        _ => {
            while cursor < slice.len() {
                let type_byte = slice[cursor];
                cursor += 1;
                let field_bytes = read_delimited_field(slice, &mut cursor, type_byte)?;

                let (text, field_html) = decode_text_field(type_byte, field_bytes)?;
                if let Some(t) = text {
                    parts.push(t);
                }
                is_html |= field_html;
            }
        }
    }

    Ok((parts.join("\n"), is_html))
}

fn parse_syn(bytes: &[u8], record_count: usize) -> Result<Vec<(String, usize)>, DictionaryError> {
    let mut synonyms = Vec::new();
    let mut pos = 0usize;
    while pos < bytes.len() {
        let nul_rel = bytes[pos..]
            .iter()
            .position(|&b| b == 0)
            .ok_or_else(|| DictionaryError::InvalidStarDict("unterminated alias in .syn".into()))?;
        let alias = std::str::from_utf8(&bytes[pos..pos + nul_rel])
            .map_err(|e| {
                DictionaryError::InvalidStarDict(format!("invalid UTF-8 alias in .syn: {e}"))
            })?
            .to_string();
        pos += nul_rel + 1;

        if pos + 4 > bytes.len() {
            return Err(DictionaryError::InvalidStarDict(format!(
                "truncated word index for alias '{alias}' in .syn"
            )));
        }
        let word_index = u32::from_be_bytes(bytes[pos..pos + 4].try_into().unwrap()) as usize;
        pos += 4;

        if word_index >= record_count {
            return Err(DictionaryError::InvalidStarDict(format!(
                ".syn alias '{alias}' references out-of-bounds index {word_index} (record count {record_count})"
            )));
        }
        synonyms.push((alias, word_index));
    }
    Ok(synonyms)
}

fn validate_relative_archive_path(path: &Path) -> Result<PathBuf, DictionaryError> {
    if path.is_absolute() {
        return Err(DictionaryError::InvalidArchive(format!(
            "archive entry has absolute path: {}",
            path.display()
        )));
    }
    let mut clean = PathBuf::new();
    for component in path.components() {
        match component {
            Component::Normal(part) => clean.push(part),
            Component::CurDir => {}
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(DictionaryError::InvalidArchive(format!(
                    "archive entry escapes destination directory: {}",
                    path.display()
                )));
            }
        }
    }
    Ok(clean)
}

fn extract_tar_gz(archive_path: &Path, dest: &Path) -> Result<(), DictionaryError> {
    let file = File::open(archive_path)?;
    let decoder = MultiGzDecoder::new(BufReader::new(file));
    let mut archive = tar::Archive::new(decoder);

    let entries = archive
        .entries()
        .map_err(|e| DictionaryError::InvalidArchive(e.to_string()))?;

    for entry_result in entries {
        let mut entry = entry_result.map_err(|e| DictionaryError::InvalidArchive(e.to_string()))?;
        let entry_type = entry.header().entry_type();
        if entry_type.is_pax_global_extensions()
            || entry_type.is_pax_local_extensions()
            || entry_type.is_gnu_longname()
            || entry_type.is_gnu_longlink()
        {
            continue;
        }

        let raw_path = entry
            .path()
            .map_err(|e| DictionaryError::InvalidArchive(e.to_string()))?
            .into_owned();
        let clean_rel = validate_relative_archive_path(&raw_path)?;

        if entry_type.is_symlink() || entry_type.is_hard_link() {
            return Err(DictionaryError::InvalidArchive(format!(
                "archive contains disallowed link entry: {}",
                raw_path.display()
            )));
        }

        if clean_rel.as_os_str().is_empty() {
            continue;
        }
        let out_path = dest.join(&clean_rel);
        if entry_type.is_dir() {
            std::fs::create_dir_all(&out_path)?;
        } else if entry_type.is_file() || entry_type == tar::EntryType::Continuous {
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut out_file = File::create(&out_path)?;
            std::io::copy(&mut entry, &mut out_file)?;
        }
    }

    Ok(())
}

fn extract_zip(archive_path: &Path, dest: &Path) -> Result<(), DictionaryError> {
    let file = File::open(archive_path)?;
    let mut archive = zip::ZipArchive::new(BufReader::new(file))
        .map_err(|e| DictionaryError::InvalidArchive(e.to_string()))?;

    for i in 0..archive.len() {
        let mut entry = archive
            .by_index(i)
            .map_err(|e| DictionaryError::InvalidArchive(e.to_string()))?;
        let Some(clean_rel) = entry.enclosed_name() else {
            return Err(DictionaryError::InvalidArchive(format!(
                "archive entry escapes destination directory: {}",
                entry.name()
            )));
        };
        if entry.is_symlink() {
            return Err(DictionaryError::InvalidArchive(format!(
                "archive contains disallowed symlink entry: {}",
                entry.name()
            )));
        }
        if clean_rel.as_os_str().is_empty() {
            continue;
        }
        let out_path = dest.join(&clean_rel);
        if entry.is_dir() {
            std::fs::create_dir_all(&out_path)?;
        } else {
            if let Some(parent) = out_path.parent() {
                std::fs::create_dir_all(parent)?;
            }
            let mut out_file = File::create(&out_path)?;
            std::io::copy(&mut entry, &mut out_file)?;
        }
    }

    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::{Compression, write::GzEncoder};
    use std::io::Write;
    use zip::write::SimpleFileOptions;

    fn build_fixture(dir: &Path, offset_bits: u8, compress_dict: bool, same_type: Option<&str>) {
        let mut dict_bytes = Vec::new();
        let mut idx_bytes = Vec::new();

        let entries = [
            (
                "Apricity",
                "The warmth of the sun in winter.\n[1913 Webster]",
            ),
            ("Halcyon", "Calm; quiet; peaceful.\n[1913 Webster]"),
        ];

        for (word, def) in entries {
            let offset = dict_bytes.len();
            if same_type.is_some() {
                dict_bytes.extend_from_slice(def.as_bytes());
            } else {
                dict_bytes.push(b'm');
                dict_bytes.extend_from_slice(def.as_bytes());
                dict_bytes.push(0);
            }
            let size = dict_bytes.len() - offset;
            idx_bytes.extend_from_slice(word.as_bytes());
            idx_bytes.push(0);
            if offset_bits == 64 {
                idx_bytes.extend_from_slice(&(offset as u64).to_be_bytes());
            } else {
                idx_bytes.extend_from_slice(&(offset as u32).to_be_bytes());
            }
            idx_bytes.extend_from_slice(&(size as u32).to_be_bytes());
        }

        let mut ifo = format!(
            "StarDict's dict ifo file\nversion=2.4.2\nwordcount={}\nidxfilesize={}\nbookname=Webster's 1913 Test\n",
            entries.len(),
            idx_bytes.len()
        );
        if offset_bits == 64 {
            ifo.push_str("idxoffsetbits=64\n");
        }
        if let Some(st) = same_type {
            ifo.push_str(&format!("sametypesequence={st}\n"));
        }

        std::fs::write(dir.join("web1913.ifo"), ifo).unwrap();
        std::fs::write(dir.join("web1913.idx"), &idx_bytes).unwrap();

        if compress_dict {
            let mut enc = GzEncoder::new(Vec::new(), Compression::default());
            enc.write_all(&dict_bytes).unwrap();
            std::fs::write(dir.join("web1913.dict.dz"), enc.finish().unwrap()).unwrap();
        } else {
            std::fs::write(dir.join("web1913.dict"), &dict_bytes).unwrap();
        }

        let mut syn_bytes = Vec::new();
        syn_bytes.extend_from_slice(b"winter sun\0");
        syn_bytes.extend_from_slice(&0u32.to_be_bytes());
        std::fs::write(dir.join("web1913.syn"), syn_bytes).unwrap();
    }

    #[test]
    fn reads_32bit_dict_dz_and_syn() {
        let tmp = tempfile::tempdir().unwrap();
        build_fixture(tmp.path(), 32, true, Some("m"));
        let data = read_stardict_dir(tmp.path()).unwrap();
        assert_eq!(data.meta.bookname, "Webster's 1913 Test");
        assert_eq!(data.meta.wordcount, 2);
        assert_eq!(data.meta.idxoffsetbits, 32);
        assert_eq!(data.meta.sametypesequence.as_deref(), Some("m"));
        assert_eq!(data.records.len(), 2);
        assert_eq!(data.records[0].headword, "Apricity");
        assert!(data.records[0].text.contains("warmth of the sun"));
        assert!(!data.records[0].is_html);
        assert_eq!(data.synonyms, vec![("winter sun".to_string(), 0)]);
    }

    #[test]
    fn reads_64bit_uncompressed_html_and_typed_records() {
        let tmp = tempfile::tempdir().unwrap();
        build_fixture(tmp.path(), 64, false, Some("h"));
        let data = read_stardict_dir(tmp.path()).unwrap();
        assert_eq!(data.meta.idxoffsetbits, 64);
        assert_eq!(data.records.len(), 2);
        assert!(data.records[1].is_html);

        let tmp_typed = tempfile::tempdir().unwrap();
        build_fixture(tmp_typed.path(), 32, false, None);
        let typed = read_stardict_dir(tmp_typed.path()).unwrap();
        assert_eq!(typed.records.len(), 2);
        assert!(typed.records[0].text.contains("warmth of the sun"));
        assert!(!typed.records[0].is_html);
    }

    #[test]
    fn reads_nested_tar_gz_archive() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        std::fs::create_dir_all(&src).unwrap();
        build_fixture(&src, 32, true, Some("m"));

        let archive_path = tmp.path().join("web1913.tar.gz");
        let file = File::create(&archive_path).unwrap();
        let enc = GzEncoder::new(file, Compression::default());
        let mut tar = tar::Builder::new(enc);
        tar.append_dir_all("repo-main/dict", &src).unwrap();
        tar.into_inner().unwrap().finish().unwrap();

        let data = read_stardict_source(&archive_path).unwrap();
        assert_eq!(data.records.len(), 2);
        assert_eq!(data.records[1].headword, "Halcyon");
    }

    #[test]
    fn reads_idx_gz_and_multi_char_sametypesequence_via_tgz() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        std::fs::create_dir_all(&src).unwrap();

        let mut dict_bytes = Vec::new();
        let payload = b"ah-PRIS-i-tee\0The warmth of the sun in winter.";
        dict_bytes.extend_from_slice(payload);

        let mut idx_bytes = Vec::new();
        idx_bytes.extend_from_slice(b"Apricity\0");
        idx_bytes.extend_from_slice(&0u32.to_be_bytes());
        idx_bytes.extend_from_slice(&(payload.len() as u32).to_be_bytes());

        let ifo = format!(
            "StarDict's dict ifo file\nversion=2.4.2\nwordcount=1\nidxfilesize={}\nbookname=Multi Type\nsametypesequence=tm\n",
            idx_bytes.len()
        );
        std::fs::write(src.join("multi.ifo"), ifo).unwrap();

        let mut idx_enc = GzEncoder::new(Vec::new(), Compression::default());
        idx_enc.write_all(&idx_bytes).unwrap();
        std::fs::write(src.join("multi.idx.gz"), idx_enc.finish().unwrap()).unwrap();
        std::fs::write(src.join("multi.dict"), &dict_bytes).unwrap();

        let archive_path = tmp.path().join("multi.tgz");
        let file = File::create(&archive_path).unwrap();
        let enc = GzEncoder::new(file, Compression::default());
        let mut tar = tar::Builder::new(enc);
        tar.append_dir_all("nested", &src).unwrap();
        tar.into_inner().unwrap().finish().unwrap();

        let data = read_stardict_source(&archive_path).unwrap();
        assert_eq!(data.records.len(), 1);
        assert_eq!(data.records[0].headword, "Apricity");
        assert!(data.records[0].text.contains("ah-PRIS-i-tee"));
        assert!(data.records[0].text.contains("warmth of the sun"));
        assert!(!data.records[0].is_html);
    }

    #[test]
    fn reads_nested_zip_archive() {
        let tmp = tempfile::tempdir().unwrap();
        let src = tmp.path().join("src");
        std::fs::create_dir_all(&src).unwrap();
        build_fixture(&src, 32, true, Some("m"));

        let zip_path = tmp.path().join("web1913.zip");
        let file = File::create(&zip_path).unwrap();
        let mut writer = zip::ZipWriter::new(file);
        let opts = SimpleFileOptions::default();
        for name in [
            "web1913.ifo",
            "web1913.idx",
            "web1913.dict.dz",
            "web1913.syn",
        ] {
            writer
                .start_file(format!("bundle/dict/{name}"), opts)
                .unwrap();
            let bytes = std::fs::read(src.join(name)).unwrap();
            writer.write_all(&bytes).unwrap();
        }
        writer.finish().unwrap();

        let data = read_stardict_source(&zip_path).unwrap();
        assert_eq!(data.records.len(), 2);
        assert_eq!(data.records[0].headword, "Apricity");
        assert_eq!(data.synonyms, vec![("winter sun".to_string(), 0)]);
    }

    #[test]
    fn reads_typed_record_with_binary_field_and_html_text() {
        let tmp = tempfile::tempdir().unwrap();
        let mut dict_bytes = Vec::new();
        // Uppercase 'P' (binary payload of 3 bytes) + lowercase 'h' (NUL-terminated HTML)
        dict_bytes.push(b'P');
        dict_bytes.extend_from_slice(&3u32.to_be_bytes());
        dict_bytes.extend_from_slice(b"\x01\x02\x03");
        dict_bytes.push(b'h');
        dict_bytes.extend_from_slice(b"<b>Calm</b>\0");

        let mut idx_bytes = Vec::new();
        idx_bytes.extend_from_slice(b"Halcyon\0");
        idx_bytes.extend_from_slice(&0u32.to_be_bytes());
        idx_bytes.extend_from_slice(&(dict_bytes.len() as u32).to_be_bytes());

        let ifo = format!(
            "StarDict's dict ifo file\nversion=2.4.2\nwordcount=1\nidxfilesize={}\nbookname=Typed\n",
            idx_bytes.len()
        );
        std::fs::write(tmp.path().join("typed.ifo"), ifo).unwrap();
        std::fs::write(tmp.path().join("typed.idx"), idx_bytes).unwrap();
        std::fs::write(tmp.path().join("typed.dict"), dict_bytes).unwrap();

        let data = read_stardict_dir(tmp.path()).unwrap();
        assert_eq!(data.records.len(), 1);
        assert_eq!(data.records[0].text, "<b>Calm</b>");
        assert!(data.records[0].is_html);
    }

    #[test]
    fn rejects_path_traversal_in_tar_gz_and_zip() {
        let tmp = tempfile::tempdir().unwrap();

        // Malicious tar.gz with `../escape.txt`
        let tar_path = tmp.path().join("evil.tar.gz");
        {
            let file = File::create(&tar_path).unwrap();
            let enc = GzEncoder::new(file, Compression::default());
            let mut tar = tar::Builder::new(enc);
            let payload = b"pwned";
            let mut header = tar::Header::new_gnu();
            header.set_size(payload.len() as u64);
            header.set_mode(0o644);
            header.set_entry_type(tar::EntryType::Regular);
            let raw = header.as_mut_bytes();
            let evil_name = b"../escape.txt";
            raw[..evil_name.len()].copy_from_slice(evil_name);
            raw[evil_name.len()] = 0;
            header.set_cksum();
            tar.append(&header, &payload[..]).unwrap();
            tar.into_inner().unwrap().finish().unwrap();
        }
        let err = read_stardict_source(&tar_path).unwrap_err();
        assert!(matches!(err, DictionaryError::InvalidArchive(_)));

        // Malicious tar.gz with absolute path `/tmp/escape.txt`
        let abs_tar_path = tmp.path().join("evil-abs.tar.gz");
        {
            let file = File::create(&abs_tar_path).unwrap();
            let enc = GzEncoder::new(file, Compression::default());
            let mut tar = tar::Builder::new(enc);
            let payload = b"pwned";
            let mut header = tar::Header::new_gnu();
            header.set_path_absolute("/tmp/escape.txt").unwrap();
            header.set_size(payload.len() as u64);
            header.set_mode(0o644);
            header.set_entry_type(tar::EntryType::Regular);
            header.set_cksum();
            tar.append(&header, &payload[..]).unwrap();
            tar.into_inner().unwrap().finish().unwrap();
        }
        let err = read_stardict_source(&abs_tar_path).unwrap_err();
        assert!(matches!(err, DictionaryError::InvalidArchive(_)));

        // Malicious zip with `../escape.txt`
        let zip_path = tmp.path().join("evil.zip");
        {
            let file = File::create(&zip_path).unwrap();
            let mut writer = zip::ZipWriter::new(file);
            writer
                .start_file("../escape.txt", SimpleFileOptions::default())
                .unwrap();
            writer.write_all(b"pwned").unwrap();
            writer.finish().unwrap();
        }
        let err = read_stardict_source(&zip_path).unwrap_err();
        assert!(matches!(err, DictionaryError::InvalidArchive(_)));
    }

    #[test]
    fn rejects_invalid_stardict_packages() {
        // Missing .ifo
        let empty = tempfile::tempdir().unwrap();
        assert!(matches!(
            read_stardict_dir(empty.path()),
            Err(DictionaryError::InvalidStarDict(_))
        ));

        // Out-of-bounds .idx entry against .dict
        let oob = tempfile::tempdir().unwrap();
        let mut idx_bytes = Vec::new();
        idx_bytes.extend_from_slice(b"Ghost\0");
        idx_bytes.extend_from_slice(&100u32.to_be_bytes());
        idx_bytes.extend_from_slice(&10u32.to_be_bytes());
        std::fs::write(
            oob.path().join("bad.ifo"),
            format!(
                "StarDict's dict ifo file\nversion=2.4.2\nwordcount=1\nidxfilesize={}\nbookname=Bad\nsametypesequence=m\n",
                idx_bytes.len()
            ),
        )
        .unwrap();
        std::fs::write(oob.path().join("bad.idx"), idx_bytes).unwrap();
        std::fs::write(oob.path().join("bad.dict"), b"short").unwrap();
        assert!(matches!(
            read_stardict_dir(oob.path()),
            Err(DictionaryError::InvalidStarDict(_))
        ));

        // Out-of-bounds .syn index
        let bad_syn = tempfile::tempdir().unwrap();
        build_fixture(bad_syn.path(), 32, false, Some("m"));
        let mut syn_bytes = Vec::new();
        syn_bytes.extend_from_slice(b"broken\0");
        syn_bytes.extend_from_slice(&99u32.to_be_bytes());
        std::fs::write(bad_syn.path().join("web1913.syn"), syn_bytes).unwrap();
        assert!(matches!(
            read_stardict_dir(bad_syn.path()),
            Err(DictionaryError::InvalidStarDict(_))
        ));

        // Unsupported archive extension
        let bad_ext = oob.path().join("dict.rar");
        std::fs::write(&bad_ext, b"not a tar or zip").unwrap();
        assert!(matches!(
            read_stardict_source(&bad_ext),
            Err(DictionaryError::InvalidArchive(_))
        ));
    }

    #[test]
    fn enforces_search_depth_limit_and_ignores_macos_metadata() {
        let tmp = tempfile::tempdir().unwrap();
        // Decoy AppleDouble and __MACOSX metadata files must be ignored
        std::fs::write(tmp.path().join("._web1913.ifo"), b"garbage").unwrap();
        let macosx = tmp.path().join("__MACOSX");
        std::fs::create_dir_all(&macosx).unwrap();
        build_fixture(&macosx, 32, false, Some("m"));

        // Depth 6 (`a/b/c/d/e/f`) must be found
        let depth6 = tmp.path().join("a/b/c/d/e/f");
        std::fs::create_dir_all(&depth6).unwrap();
        build_fixture(&depth6, 32, false, Some("m"));
        let data = read_stardict_dir(tmp.path()).unwrap();
        assert_eq!(data.records.len(), 2);

        // Depth 7 (`a/b/c/d/e/f/g`) must not be found
        let deep = tempfile::tempdir().unwrap();
        let depth7 = deep.path().join("a/b/c/d/e/f/g");
        std::fs::create_dir_all(&depth7).unwrap();
        build_fixture(&depth7, 32, false, Some("m"));
        assert!(matches!(
            read_stardict_dir(deep.path()),
            Err(DictionaryError::InvalidStarDict(_))
        ));
    }
}
