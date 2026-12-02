use crate::stardict::RawStarDictRecord;
use regex::Regex;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::LazyLock;
use unicode_normalization::UnicodeNormalization;

const LEAD_DEFINITION_MAX_CHARS: usize = 220;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedQuote {
    pub text: String,
    pub author: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedSubSense {
    pub label: String,
    pub definition: String,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedSense {
    pub number: Option<String>,
    pub labels: Vec<String>,
    pub definition: String,
    pub sub_senses: Vec<ParsedSubSense>,
    pub quotes: Vec<ParsedQuote>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedHomograph {
    pub headword: String,
    pub pronunciation: Option<String>,
    pub part_of_speech: Option<String>,
    pub etymology: Option<String>,
    pub senses: Vec<ParsedSense>,
    pub synonyms: Vec<String>,
    pub synonym_note: Option<String>,
    pub cross_references: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ParsedEntryBundle {
    pub headword: String,
    pub normalized: String,
    pub sort_key: String,
    pub pronunciation: Option<String>,
    pub part_of_speech: Option<String>,
    pub lead_definition: String,
    pub homographs: Vec<ParsedHomograph>,
    pub raw_text: String,
    pub sense_count: usize,
    pub has_quote: bool,
    pub has_etymology: bool,
    pub is_stub: bool,
    pub substantive_prose_len: usize,
    pub all_proper_noun: bool,
    pub only_narrow_technical: bool,
    pub has_evocative_tag: bool,
    pub has_syn_note: bool,
    pub quote_count: usize,
}

static HTML_BR_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?i)<br\s*/?>").expect("valid HTML br regex"));
static HTML_BLOCK_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)</?(?:p|div|li|blockquote|tr|h[1-6])(?:\s[^>]*)?>")
        .expect("valid HTML block regex")
});
static HTML_TAG_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"<[^>]+>").expect("valid HTML tag regex"));
static HTML_NUM_ENTITY_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"&#(x[0-9a-fA-F]+|[0-9]+);").expect("valid entity regex"));

static FOOTER_LINE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?mi)^\s*\[1913 Webster(?:;[^\]]*)?\]\s*$").expect("valid footer line regex")
});
static FOOTER_INLINE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?i)\s*\[1913 Webster(?:;[^\]]*)?\]\s*$").expect("valid footer inline regex")
});
static MULTI_BLANK_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"\n{3,}").expect("valid blank line regex"));

static HEADER_POS_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"^(?P<token>[^,\n]{1,80}?),\s*(?P<pos>(?:p\.\s*pr\.\s*&\s*vb\.\s*n\.|imp\.\s*&\s*p\.\s*p\.|v\.\s*t\.\s*&\s*i\.|v\.\s*i\.\s*&\s*t\.|v\.\s*t\.\s*&\s*p\.\s*p\.|p\.\s*p\.\s*&\s*a\.|n\.\s*&\s*v\.|n\.\s*&\s*a\.|a\.\s*&\s*n\.|a\.\s*&\s*adv\.|adv\.\s*&\s*prep\.|prep\.\s*&\s*adv\.|conj\.\s*&\s*adv\.|pron\.\s*&\s*a\.|a\.\s*&\s*pron\.|n\.\s*prop\.|prop\.\s*n\.|v\.\s*impers\.|v\.\s*aux\.|v\.\s*t\.|v\.\s*i\.|v\.\s*n\.|n\.\s*pl\.|n\.\s*sing\.|p\.\s*pr\.|vb\.\s*n\.|p\.\s*p\.|p\.\s*a\.|interj\.|prep\.|conj\.|pron\.|adv\.|imp\.|sing\.|superl\.|comp\.|pref\.|suf\.|pl\.|n\.|a\.|v\.))(?P<tail>$|\s.*|;.*|\[.*|\(.*)",
    )
    .expect("valid header POS regex")
});

static SYN_START_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"(?m)(?:^|\n)\s*Syn\.\s*(?:--|:|-)?\s+").expect("valid Syn block regex")
});
static SYN_INLINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"(?:\.\s+|\n\s*)Syn\.\s*--\s*").expect("valid inline Syn regex"));

static NUMBERED_SENSE_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^(\d{1,2})\.\s+(.*)$").expect("valid sense line regex"));
static LABEL_PREFIX_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\(([^()\n]{1,35})\)\s*").expect("valid label prefix regex"));

static QUOTED_ATTR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r#""([^"]{2,})"\s*--\s*([A-Z][^\n";]{0,55})"#)
        .expect("valid quoted attribution regex")
});
static STANDALONE_ATTR_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(r"^\s*--\s*([A-Z][^\n]{0,60})\s*$").expect("valid standalone attribution regex")
});

static CROSS_REF_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"(?:See\s+Note\s+under|See(?:\s+also)?|Cf\.|Same\s+as|Alt\.\s+of|Var\.\s+of|Obs\.\s+form\s+of|(?:imp\.\s*&\s*)?p\.\s*p\.\s+of|p\.\s*pr\.\s*&\s*vb\.\s*n\.\s+of|pl\.\s+of)\s+([A-Z][A-Za-z'\-]+(?:\s+[A-Za-z'\-]+){0,3}?)(?:[.;,\)\]\n]|$|\s+(?:and|or|under|in)\b)",
    )
    .expect("valid cross-ref regex")
});

static STUB_CLAUSE_RE: LazyLock<Regex> = LazyLock::new(|| {
    Regex::new(
        r"\b(?:See(?:\s+also)?|Cf\.|Same\s+as|Alt\.\s+of|Var\.\s+of|Obs\.\s+form\s+of|(?i:(?:imp\.\s*&\s*)?p\.\s*p\.\s+of|p\.\s*pr\.\s*&\s*vb\.\s*n\.\s+of|pl\.\s+of|p\.\s*a\.\s+of|imp\.\s+of|pres\.\s+of|fem\.\s+of|comp\.\s+of|superl\.\s+of|sing\.\s+of|contr\.\s+of|abbr\.\s+of))\s+[^.;]+(?:\.|;|$)",
    )
    .expect("valid stub clause regex")
});

static SUB_SENSE_PAREN_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^\(([a-z])\)\s+(.*)$").expect("valid paren sub-sense regex"));
static SUB_SENSE_DOT_LINE_RE: LazyLock<Regex> =
    LazyLock::new(|| Regex::new(r"^([a-z])\.\s+(.*)$").expect("valid dot sub-sense regex"));

/// Normalizes a headword using Unicode NFC, trimmed and collapsed internal whitespace, lowercased.
pub fn normalize_headword(raw: &str) -> String {
    let collapsed = collapse_whitespace(raw);
    collapsed.to_lowercase().nfc().collect()
}

/// Folds a headword or alias to a diacritic-stripped, lowercase, punctuation-spaced form for alias matching.
pub fn fold_alias(raw: &str) -> String {
    fold_text(raw, false)
}

/// Produces an ASCII-folded lowercase alphanumeric + single-space sort key for alphabetical cursor ordering.
pub fn make_sort_key(raw: &str) -> String {
    fold_text(raw, true)
}

fn is_combining_mark(c: char) -> bool {
    ('\u{0300}'..='\u{036F}').contains(&c)
        || ('\u{1AB0}'..='\u{1AFF}').contains(&c)
        || ('\u{1DC0}'..='\u{1DFF}').contains(&c)
        || ('\u{20D0}'..='\u{20FF}').contains(&c)
        || ('\u{FE20}'..='\u{FE2F}').contains(&c)
}

fn fold_special_latin(c: char) -> Option<&'static str> {
    match c {
        'æ' | 'Æ' => Some("ae"),
        'œ' | 'Œ' => Some("oe"),
        'ß' => Some("ss"),
        'ø' | 'Ø' => Some("o"),
        'ł' | 'Ł' => Some("l"),
        'đ' | 'Đ' | 'ð' | 'Ð' => Some("d"),
        'þ' | 'Þ' => Some("th"),
        _ => None,
    }
}

fn fold_text(raw: &str, ascii_only: bool) -> String {
    let mut buf = String::with_capacity(raw.len());
    for c in raw.nfd() {
        if is_combining_mark(c) {
            continue;
        }
        if let Some(mapped) = fold_special_latin(c) {
            buf.push_str(mapped);
            continue;
        }
        for lc in c.to_lowercase() {
            let keep = if ascii_only {
                lc.is_ascii_alphanumeric()
            } else {
                lc.is_alphanumeric()
            };
            if keep {
                buf.push(lc);
            } else {
                buf.push(' ');
            }
        }
    }
    collapse_whitespace(&buf)
}

fn collapse_whitespace(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for word in s.split_whitespace() {
        if !out.is_empty() {
            out.push(' ');
        }
        out.push_str(word);
    }
    out
}

/// Parses raw StarDict records into structured Webster's 1913 entries and merges duplicate normalized headwords.
pub fn parse_and_merge_records(
    records: &[RawStarDictRecord],
) -> Vec<(ParsedEntryBundle, Vec<usize>)> {
    struct PendingGroup {
        headword: String,
        headword_is_stub: bool,
        normalized: String,
        homographs: Vec<ParsedHomograph>,
        homograph_stubs: Vec<bool>,
        raw_texts: Vec<String>,
        indices: Vec<usize>,
    }

    let mut by_norm: HashMap<String, usize> = HashMap::new();
    let mut groups: Vec<PendingGroup> = Vec::new();

    for (idx, rec) in records.iter().enumerate() {
        let normalized = normalize_headword(&rec.headword);
        let parsed = parse_single_record(rec);
        let rec_headword = rec.headword.trim();
        let display_headword = if rec_headword.is_empty() {
            parsed.homograph.headword.clone()
        } else {
            rec_headword.to_string()
        };

        if let Some(&group_idx) = by_norm.get(&normalized) {
            let group = &mut groups[group_idx];
            group.indices.push(idx);
            if group.headword_is_stub && !parsed.is_stub && !display_headword.is_empty() {
                group.headword = display_headword;
                group.headword_is_stub = false;
            }
            group.homographs.push(parsed.homograph);
            group.homograph_stubs.push(parsed.is_stub);
            if !parsed.raw_text.is_empty() {
                group.raw_texts.push(parsed.raw_text);
            }
        } else {
            let group_idx = groups.len();
            by_norm.insert(normalized.clone(), group_idx);
            let mut raw_texts = Vec::new();
            if !parsed.raw_text.is_empty() {
                raw_texts.push(parsed.raw_text);
            }
            groups.push(PendingGroup {
                headword: display_headword,
                headword_is_stub: parsed.is_stub,
                normalized,
                homographs: vec![parsed.homograph],
                homograph_stubs: vec![parsed.is_stub],
                raw_texts,
                indices: vec![idx],
            });
        }
    }

    groups
        .into_iter()
        .map(|g| {
            let bundle = build_bundle(
                g.headword,
                g.normalized,
                g.homographs,
                g.homograph_stubs,
                g.raw_texts.join("\n\n"),
            );
            (bundle, g.indices)
        })
        .collect()
}

struct SingleParsedRecord {
    homograph: ParsedHomograph,
    raw_text: String,
    is_stub: bool,
}

fn parse_single_record(record: &RawStarDictRecord) -> SingleParsedRecord {
    let raw_text = clean_record_text(&record.text, record.is_html);
    let headword = record.headword.trim().to_string();

    if raw_text.trim().is_empty() {
        return SingleParsedRecord {
            homograph: ParsedHomograph {
                headword,
                pronunciation: None,
                part_of_speech: None,
                etymology: None,
                senses: Vec::new(),
                synonyms: Vec::new(),
                synonym_note: None,
                cross_references: Vec::new(),
            },
            raw_text,
            is_stub: true,
        };
    }

    let after_echo = strip_leading_headword_echo(&raw_text, &headword);
    let (pronunciation, part_of_speech, after_pos) = extract_pron_and_pos(after_echo, &headword);
    let after_inflection = skip_header_inflection_note(after_pos);
    let (etymology, body_start) = extract_etymology(after_inflection);

    let (senses_section, syn_section) = split_syn_section(body_start);
    let (synonyms, synonym_note, syn_cross_refs) =
        syn_section
            .map(parse_syn_block)
            .unwrap_or((Vec::new(), None, Vec::new()));

    let senses = parse_senses(senses_section);

    let mut cross_references = extract_cross_references(senses_section);
    for cr in syn_cross_refs {
        push_unique(&mut cross_references, cr);
    }
    if cross_references.is_empty() && !after_pos.is_empty() {
        // Handle inflection stubs like `Walked, imp. & p. p. of Walk.` where POS swallowed `imp. & p. p.`
        let reconstructed = match part_of_speech.as_deref() {
            Some(pos) => format!("{pos} {}", after_pos.trim_start()),
            None => after_pos.to_string(),
        };
        for cr in extract_cross_references(&reconstructed) {
            push_unique(&mut cross_references, cr);
        }
    }

    let is_stub = detect_homograph_stub(
        part_of_speech.as_deref(),
        after_pos,
        &senses,
        &synonyms,
        synonym_note.as_deref(),
    );

    SingleParsedRecord {
        homograph: ParsedHomograph {
            headword,
            pronunciation,
            part_of_speech,
            etymology,
            senses,
            synonyms,
            synonym_note,
            cross_references,
        },
        raw_text,
        is_stub,
    }
}

fn clean_record_text(text: &str, is_html: bool) -> String {
    let mut s = text.replace("\r\n", "\n").replace('\r', "\n");
    if is_html {
        s = strip_html_to_text(&s);
    }
    s = FOOTER_LINE_RE.replace_all(&s, "").into_owned();
    s = FOOTER_INLINE_RE.replace_all(&s, "").into_owned();
    s = MULTI_BLANK_RE.replace_all(&s, "\n\n").into_owned();
    s.trim_matches('\n').trim_end().to_string()
}

fn strip_html_to_text(html: &str) -> String {
    let s = HTML_BR_RE.replace_all(html, "\n");
    let s = HTML_BLOCK_RE.replace_all(&s, "\n");
    let s = HTML_TAG_RE.replace_all(&s, "");
    decode_html_entities(&s)
}

fn decode_html_entities(text: &str) -> String {
    let decoded_num = HTML_NUM_ENTITY_RE.replace_all(text, |caps: &regex::Captures<'_>| {
        let raw = &caps[1];
        let code = if let Some(hex) = raw.strip_prefix('x').or_else(|| raw.strip_prefix('X')) {
            u32::from_str_radix(hex, 16).ok()
        } else {
            raw.parse::<u32>().ok()
        };
        code.and_then(char::from_u32)
            .map_or_else(|| caps[0].to_string(), |c| c.to_string())
    });

    decoded_num
        .replace("&nbsp;", " ")
        .replace("&quot;", "\"")
        .replace("&#39;", "'")
        .replace("&apos;", "'")
        .replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&amp;", "&")
}

fn strip_leading_headword_echo<'a>(text: &'a str, headword: &str) -> &'a str {
    let trimmed = text.trim_start_matches('\n');
    let Some((first_line, rest)) = trimmed.split_once('\n') else {
        return trimmed;
    };
    let rest_trimmed = rest.trim_start_matches('\n');
    if rest_trimmed.trim().is_empty() {
        return trimmed;
    }
    let first_clean = first_line.trim();
    if !headword.is_empty()
        && (first_clean.eq_ignore_ascii_case(headword)
            || normalize_headword(first_clean) == normalize_headword(headword)
            || strip_pronunciation_marks(first_clean).eq_ignore_ascii_case(headword))
    {
        return rest_trimmed;
    }
    trimmed
}

fn strip_pronunciation_marks(s: &str) -> String {
    s.chars()
        .filter(|&c| !matches!(c, '"' | '*' | '`' | '\''))
        .collect()
}

fn extract_pron_and_pos<'a>(
    text: &'a str,
    headword: &str,
) -> (Option<String>, Option<String>, &'a str) {
    let leading_ws_len = text.len() - text.trim_start().len();
    let trimmed = &text[leading_ws_len..];
    let first_line_end = trimmed.find('\n').unwrap_or(trimmed.len());
    let first_line = &trimmed[..first_line_end];

    let Some(caps) = HEADER_POS_RE.captures(first_line) else {
        return (None, None, trimmed);
    };
    let token = caps.name("token").map_or("", |m| m.as_str()).trim();
    // Guard against matching a comma inside an ordinary definition sentence.
    if token.split_whitespace().count() > 4 {
        return (None, None, trimmed);
    }

    let pos = caps
        .name("pos")
        .map(|m| collapse_whitespace(m.as_str()))
        .filter(|s| !s.is_empty());
    let tail_start = caps.name("tail").map_or(first_line_end, |m| m.start());
    let after_pos = &trimmed[tail_start..];

    let has_pron_markers = token.contains('"')
        || token.contains('*')
        || token.contains('`')
        || (token.contains('\'') && !token.eq_ignore_ascii_case(headword.trim()));

    let pronunciation = if has_pron_markers && !token.is_empty() {
        Some(token.to_string())
    } else {
        None
    };

    (pronunciation, pos, after_pos)
}

fn skip_header_inflection_note(text: &str) -> &str {
    let mut cur = text.trim_start();
    // Optional `; pl. Children.` or `; fem. ...` directly before `Etym:` or `1.`
    if let Some(after_semi) = cur.strip_prefix(';') {
        if let Some(etym_pos) = find_case_insensitive(after_semi, "Etym:") {
            let prefix = &after_semi[..etym_pos];
            if !prefix.contains('\n') || prefix.trim().len() <= 60 {
                return after_semi[etym_pos..].trim_start();
            }
        }
        let trimmed_semi = after_semi.trim_start();
        let lower_semi = trimmed_semi
            .chars()
            .take(12)
            .collect::<String>()
            .to_ascii_lowercase();
        let is_header_inflection = ["pl.", "fem.", "sing.", "comp.", "superl.", "obs."]
            .iter()
            .any(|p| lower_semi.starts_with(p));
        if is_header_inflection && let Some(nl_pos) = trimmed_semi.find('\n') {
            let after_nl = trimmed_semi[nl_pos + 1..].trim_start();
            if !after_nl.is_empty() {
                cur = after_nl;
            }
        }
    }

    // Optional `[imp. & p. p. ...]` before `Etym:` or senses
    if cur.starts_with('[') {
        let lower_preview = cur
            .chars()
            .take(24)
            .collect::<String>()
            .to_ascii_lowercase();
        let looks_like_inflection = [
            "[imp.",
            "[p. p.",
            "[p. pr.",
            "[pl.",
            "[comp.",
            "[superl.",
            "[pres.",
            "[sing.",
            "[fem.",
            "[obs. imp.",
        ]
        .iter()
        .any(|p| lower_preview.starts_with(p));
        if looks_like_inflection && let Some((_, after_bracket)) = consume_balanced_brackets(cur) {
            cur = after_bracket.trim_start();
        }
    }
    cur
}

fn find_case_insensitive(haystack: &str, needle: &str) -> Option<usize> {
    let lower_h = haystack.to_ascii_lowercase();
    let lower_n = needle.to_ascii_lowercase();
    lower_h.find(&lower_n)
}

fn extract_etymology(text: &str) -> (Option<String>, &str) {
    let trimmed = text.trim_start();
    let lower_prefix = trimmed
        .chars()
        .take(6)
        .collect::<String>()
        .to_ascii_lowercase();
    if !lower_prefix.starts_with("etym:") {
        return (None, trimmed);
    }

    let after_colon = trimmed["etym:".len()..].trim_start();
    if after_colon.starts_with('[')
        && let Some((inner, rest)) = consume_balanced_brackets(after_colon)
    {
        let cleaned = collapse_whitespace(inner);
        let etym = (!cleaned.is_empty()).then_some(cleaned);
        return (etym, rest.trim_start());
    }

    // Fallback when brackets are omitted or unbalanced.
    let end = after_colon
        .find("\n\n")
        .or_else(|| after_colon.find('\n'))
        .unwrap_or(after_colon.len());
    let cleaned = collapse_whitespace(
        after_colon[..end]
            .trim()
            .trim_start_matches('[')
            .trim_end_matches(']'),
    );
    let etym = (!cleaned.is_empty()).then_some(cleaned);
    (etym, after_colon[end..].trim_start())
}

fn consume_balanced_brackets(s: &str) -> Option<(&str, &str)> {
    if !s.starts_with('[') {
        return None;
    }
    let mut depth: usize = 0;
    for (idx, ch) in s.char_indices() {
        match ch {
            '[' => depth += 1,
            ']' => {
                depth = depth.saturating_sub(1);
                if depth == 0 {
                    return Some((&s[1..idx], &s[idx + 1..]));
                }
            }
            _ => {}
        }
    }
    // Unclosed bracket fallback: consume until blank line or end.
    let end = s.find("\n\n").unwrap_or(s.len());
    Some((&s[1..end], &s[end..]))
}

fn split_syn_section(body: &str) -> (&str, Option<&str>) {
    if let Some(m) = SYN_START_RE.find(body) {
        let before = body[..m.start()].trim_end();
        let after = &body[m.end()..];
        return (before, Some(after));
    }
    if let Some(m) = SYN_INLINE_RE.find(body) {
        let dot_keep = usize::from(body[m.start()..].starts_with('.'));
        let before = body[..m.start() + dot_keep].trim_end();
        let after = &body[m.end()..];
        return (before, Some(after));
    }
    (body, None)
}

fn parse_syn_block(syn_body: &str) -> (Vec<String>, Option<String>, Vec<String>) {
    let cross_refs = extract_cross_references(syn_body);
    let paragraphs: Vec<String> = syn_body
        .split("\n\n")
        .map(collapse_whitespace)
        .filter(|p| !p.is_empty())
        .collect();
    if paragraphs.is_empty() {
        return (Vec::new(), None, cross_refs);
    }

    let joined = paragraphs.join("\n\n");
    let (list_part, note_part) = split_syn_list_and_note(&joined, &paragraphs);

    let mut synonyms = Vec::new();
    if let Some(list_str) = list_part {
        for raw_item in split_outside_parens(list_str, &[',', ';']) {
            let item = raw_item.trim().trim_end_matches('.').trim();
            if item.is_empty() {
                continue;
            }
            let lower = item.to_ascii_lowercase();
            if lower.starts_with("see ") || lower.starts_with("cf.") {
                continue;
            }
            if item.split_whitespace().count() <= 5 {
                push_unique(&mut synonyms, item.to_string());
            }
        }
    }

    let synonym_note = note_part
        .map(|s| collapse_whitespace(&s))
        .filter(|s| !s.is_empty())
        .filter(|s| {
            let lower = s.to_ascii_lowercase();
            !(lower.starts_with("see ") && s.split_whitespace().count() <= 6)
        });

    (synonyms, synonym_note, cross_refs)
}

fn split_syn_list_and_note<'a>(
    joined: &'a str,
    paragraphs: &'a [String],
) -> (Option<&'a str>, Option<String>) {
    // Explicit ` -- ` separator after the list, e.g. `Bravery; valor. -- Courage is...`
    if let Some((left, right)) = split_on_double_dash(joined) {
        let right_trimmed = right.trim();
        let note = (!right_trimmed.is_empty()).then(|| right_trimmed.to_string());
        return (Some(left), note);
    }

    if paragraphs.len() >= 2 && looks_like_syn_list(&paragraphs[0]) {
        return (Some(&paragraphs[0]), Some(paragraphs[1..].join("\n\n")));
    }

    if let Some((first_sent, rest)) = joined.split_once(". ")
        && looks_like_syn_list(first_sent)
        && rest.split_whitespace().count() >= 5
    {
        return (Some(first_sent), Some(rest.to_string()));
    }

    if looks_like_syn_list(joined) {
        return (Some(joined), None);
    }

    (None, Some(joined.to_string()))
}

fn split_on_double_dash(s: &str) -> Option<(&str, &str)> {
    let idx = s.find(" -- ").or_else(|| s.find("\n-- "))?;
    Some((&s[..idx], &s[idx + 4..]))
}

fn looks_like_syn_list(s: &str) -> bool {
    let parts: Vec<&str> = split_outside_parens(s, &[',', ';'])
        .into_iter()
        .map(str::trim)
        .filter(|p| !p.is_empty())
        .collect();
    !parts.is_empty() && parts.iter().all(|p| p.split_whitespace().count() <= 4)
}

fn split_outside_parens<'a>(s: &'a str, delims: &[char]) -> Vec<&'a str> {
    let mut out = Vec::new();
    let mut depth: usize = 0;
    let mut start = 0;
    for (idx, ch) in s.char_indices() {
        match ch {
            '(' => depth += 1,
            ')' => depth = depth.saturating_sub(1),
            c if depth == 0 && delims.contains(&c) => {
                out.push(&s[start..idx]);
                start = idx + c.len_utf8();
            }
            _ => {}
        }
    }
    out.push(&s[start..]);
    out
}

struct RawSenseBlock {
    number: Option<String>,
    text: String,
}

fn parse_senses(senses_section: &str) -> Vec<ParsedSense> {
    let trimmed = senses_section.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }

    let blocks = split_sense_blocks(trimmed);
    blocks
        .into_iter()
        .filter_map(|block| parse_single_sense_block(block.number, &block.text))
        .collect()
}

fn split_sense_blocks(text: &str) -> Vec<RawSenseBlock> {
    let mut blocks: Vec<RawSenseBlock> = Vec::new();
    let mut current_num: Option<String> = None;
    let mut current_lines: Vec<String> = Vec::new();
    let mut last_sense_num: usize = 0;

    for raw_line in text.lines() {
        let line_trimmed = raw_line.trim_start();
        if let Some(caps) = NUMBERED_SENSE_LINE_RE.captures(line_trimmed)
            && let Ok(n) = caps[1].parse::<usize>()
        {
            let is_boundary = if last_sense_num == 0 {
                n == 1
            } else {
                n > last_sense_num && n <= last_sense_num + 2
            };
            if is_boundary {
                flush_sense_block(&mut blocks, current_num.take(), &mut current_lines);
                last_sense_num = n;
                current_num = Some(caps[1].to_string());
                current_lines.push(caps[2].to_string());
                continue;
            }
        }
        current_lines.push(raw_line.to_string());
    }
    flush_sense_block(&mut blocks, current_num, &mut current_lines);

    // Handle inline sequential sense numbers on single-line definitions (e.g. `1. Foo. 2. Bar.`).
    let mut expanded = Vec::with_capacity(blocks.len());
    for block in blocks {
        if let Some(ref num_str) = block.number
            && let Ok(start_n) = num_str.parse::<usize>()
        {
            expanded.extend(split_inline_numbered_senses(start_n, &block.text));
            continue;
        }
        expanded.push(block);
    }
    expanded
}

fn flush_sense_block(
    blocks: &mut Vec<RawSenseBlock>,
    number: Option<String>,
    lines: &mut Vec<String>,
) {
    let joined = lines.join("\n");
    lines.clear();
    if number.is_some() || !joined.trim().is_empty() {
        blocks.push(RawSenseBlock {
            number,
            text: joined,
        });
    }
}

fn split_inline_numbered_senses(start_n: usize, text: &str) -> Vec<RawSenseBlock> {
    let mut out = Vec::new();
    let mut cur_n = start_n;
    let mut rest = text;

    loop {
        let next_marker = format!(". {}. ", cur_n + 1);
        if let Some(pos) = find_outside_quotes(rest, &next_marker) {
            out.push(RawSenseBlock {
                number: Some(cur_n.to_string()),
                text: rest[..pos + 1].to_string(),
            });
            rest = &rest[pos + next_marker.len()..];
            cur_n += 1;
        } else {
            out.push(RawSenseBlock {
                number: Some(cur_n.to_string()),
                text: rest.to_string(),
            });
            break;
        }
    }
    out
}

fn find_outside_quotes(haystack: &str, needle: &str) -> Option<usize> {
    let mut in_quotes = false;
    let bytes = haystack.as_bytes();
    for i in 0..haystack.len() {
        if !haystack.is_char_boundary(i) {
            continue;
        }
        if bytes[i] == b'"' {
            in_quotes = !in_quotes;
        } else if !in_quotes && haystack[i..].starts_with(needle) {
            return Some(i);
        }
    }
    None
}

fn parse_single_sense_block(number: Option<String>, raw: &str) -> Option<ParsedSense> {
    let (labels, after_labels) = extract_sense_labels(raw.trim_start());
    let (quotes, without_quotes) = extract_sense_quotes(after_labels);
    let (definition, sub_senses) = extract_sub_senses(&without_quotes);

    if definition.is_empty() && sub_senses.is_empty() && quotes.is_empty() {
        return None;
    }

    Some(ParsedSense {
        number,
        labels,
        definition,
        sub_senses,
        quotes,
    })
}

fn extract_sense_labels(mut s: &str) -> (Vec<String>, &str) {
    let mut labels = Vec::new();
    while let Some(caps) = LABEL_PREFIX_RE.captures(s) {
        let candidate = caps[1].trim();
        let looks_like_label = candidate.split_whitespace().count() <= 4
            && (candidate.ends_with('.')
                || candidate.chars().next().is_some_and(|c| c.is_uppercase()));
        if !looks_like_label {
            break;
        }
        labels.push(candidate.to_string());
        let consumed = caps.get(0).map_or(0, |m| m.end());
        s = s[consumed..].trim_start();
    }
    (labels, s)
}

fn extract_sense_quotes(text: &str) -> (Vec<ParsedQuote>, String) {
    let mut quotes = Vec::new();
    let mut remaining = String::with_capacity(text.len());
    let mut cursor = 0;

    // Pass 1: Extract `"..." --Author.` (can span newlines inside quotes).
    for caps in QUOTED_ATTR_RE.captures_iter(text) {
        let full = caps.get(0).expect("match 0");
        let quote_raw = caps.get(1).expect("quote group").as_str();
        let author_raw = caps.get(2).expect("author group").as_str();
        let quote_text = collapse_whitespace(quote_raw);
        let author = clean_author(author_raw);
        if !quote_text.is_empty() {
            quotes.push(ParsedQuote {
                text: quote_text,
                author,
            });
            remaining.push_str(&text[cursor..full.start()]);
            cursor = full.end();
        }
    }
    remaining.push_str(&text[cursor..]);

    // Pass 2: Extract unquoted verse/prose quotes terminated by a standalone `--Author.` line.
    let lines: Vec<&str> = remaining.lines().collect();
    let mut keep_line = vec![true; lines.len()];
    let mut idx = 0;
    while idx < lines.len() {
        if let Some(caps) = STANDALONE_ATTR_RE.captures(lines[idx]) {
            let mut quote_start = idx;
            while quote_start > 0 {
                let prev = lines[quote_start - 1].trim();
                if prev.is_empty()
                    || SUB_SENSE_PAREN_LINE_RE.is_match(prev)
                    || SUB_SENSE_DOT_LINE_RE.is_match(prev)
                    || NUMBERED_SENSE_LINE_RE.is_match(prev)
                {
                    break;
                }
                // If line 0 is the sense opening definition or an earlier line is less indented than the quote, stop.
                if quote_start < idx {
                    let prev_indent =
                        lines[quote_start - 1].len() - lines[quote_start - 1].trim_start().len();
                    let cur_indent =
                        lines[quote_start].len() - lines[quote_start].trim_start().len();
                    if quote_start - 1 == 0 || prev_indent < cur_indent {
                        break;
                    }
                }
                quote_start -= 1;
            }
            if quote_start < idx {
                let q_text = collapse_whitespace(&lines[quote_start..idx].join(" "));
                if !q_text.is_empty() {
                    quotes.push(ParsedQuote {
                        text: q_text,
                        author: clean_author(&caps[1]),
                    });
                    for flag in &mut keep_line[quote_start..=idx] {
                        *flag = false;
                    }
                }
            }
        }
        idx += 1;
    }

    let kept: Vec<&str> = lines
        .into_iter()
        .zip(keep_line)
        .filter_map(|(line, keep)| keep.then_some(line))
        .collect();

    (quotes, kept.join("\n"))
}

fn clean_author(raw: &str) -> Option<String> {
    let cleaned = collapse_whitespace(raw)
        .trim_end_matches('.')
        .trim()
        .to_string();
    (!cleaned.is_empty()).then_some(cleaned)
}

fn extract_sub_senses(text: &str) -> (String, Vec<ParsedSubSense>) {
    let mut lead_lines: Vec<String> = Vec::new();
    let mut sub_senses: Vec<ParsedSubSense> = Vec::new();
    let mut cur_label: Option<String> = None;
    let mut cur_lines: Vec<String> = Vec::new();
    let mut expected_next: Option<u8> = None;

    for raw_line in text.lines() {
        let line_trimmed = raw_line.trim_start();
        let matched = SUB_SENSE_PAREN_LINE_RE
            .captures(line_trimmed)
            .or_else(|| SUB_SENSE_DOT_LINE_RE.captures(line_trimmed));

        if let Some(caps) = matched {
            let letter = caps[1].as_bytes()[0];
            let valid_seq = match expected_next {
                None => letter == b'a',
                Some(exp) => letter == exp || letter == exp + 1,
            };
            if valid_seq {
                if let Some(lbl) = cur_label.take() {
                    let def = collapse_whitespace(&cur_lines.join(" "));
                    cur_lines.clear();
                    if !def.is_empty() {
                        sub_senses.push(ParsedSubSense {
                            label: lbl,
                            definition: def,
                        });
                    }
                }
                cur_label = Some((letter as char).to_string());
                cur_lines.push(caps[2].to_string());
                expected_next = Some(letter + 1);
                continue;
            }
        }

        if cur_label.is_some() {
            cur_lines.push(raw_line.to_string());
        } else {
            lead_lines.push(raw_line.to_string());
        }
    }

    if let Some(lbl) = cur_label {
        let def = collapse_whitespace(&cur_lines.join(" "));
        if !def.is_empty() {
            sub_senses.push(ParsedSubSense {
                label: lbl,
                definition: def,
            });
        }
    }

    // Fallback for inline `(a) ... (b) ...` on a single line when no line-level sub-senses matched.
    let lead_text = collapse_whitespace(&lead_lines.join(" "));
    if sub_senses.is_empty()
        && let Some((prefix, inline_subs)) = split_inline_paren_subsenses(&lead_text)
    {
        return (prefix, inline_subs);
    }

    (lead_text, sub_senses)
}

fn split_inline_paren_subsenses(text: &str) -> Option<(String, Vec<ParsedSubSense>)> {
    let start_a = if text.starts_with("(a) ") {
        Some(0)
    } else {
        text.find(" (a) ").map(|i| i + 1)
    }?;
    // Require `(b) ` so isolated `(a)` inside prose isn't misread as a sub-sense list.
    text[start_a..].find(" (b) ")?;

    let prefix = text[..start_a].trim().to_string();
    let mut subs = Vec::new();
    let mut cur_letter = b'a';
    let mut rest = &text[start_a + "(a) ".len()..];

    loop {
        let next_letter = cur_letter + 1;
        let next_marker = format!(" ({}) ", next_letter as char);
        if let Some(pos) = rest.find(&next_marker) {
            let def = rest[..pos].trim().to_string();
            if !def.is_empty() {
                subs.push(ParsedSubSense {
                    label: (cur_letter as char).to_string(),
                    definition: def,
                });
            }
            rest = &rest[pos + next_marker.len()..];
            cur_letter = next_letter;
        } else {
            let def = rest.trim().to_string();
            if !def.is_empty() {
                subs.push(ParsedSubSense {
                    label: (cur_letter as char).to_string(),
                    definition: def,
                });
            }
            break;
        }
    }

    (!subs.is_empty()).then_some((prefix, subs))
}

fn extract_cross_references(text: &str) -> Vec<String> {
    const IGNORED_WORDS: &[&str] = &[
        "Note", "Appendix", "Table", "Gr", "Fr", "AS", "OE", "OF", "LL", "NL", "ML", "LG", "OHG",
        "MHG", "Goth", "Skr", "Heb", "Ar", "It", "Sp", "Pg", "Sw", "Dan", "Icel", "Scot", "Ir",
        "Gael", "Russ", "Ger", "Lat", "Eng",
    ];
    let mut refs = Vec::new();
    for caps in CROSS_REF_RE.captures_iter(text) {
        let target = collapse_whitespace(&caps[1]);
        if target.chars().filter(|c| c.is_alphabetic()).count() < 2 {
            continue;
        }
        if IGNORED_WORDS.contains(&target.as_str()) {
            continue;
        }
        push_unique(&mut refs, target);
    }
    refs
}

fn push_unique(vec: &mut Vec<String>, item: String) {
    if !vec.iter().any(|existing| existing == &item) {
        vec.push(item);
    }
}

fn detect_homograph_stub(
    pos: Option<&str>,
    after_pos: &str,
    senses: &[ParsedSense],
    synonyms: &[String],
    syn_note: Option<&str>,
) -> bool {
    if syn_note.is_some() || !synonyms.is_empty() {
        return false;
    }
    if senses.is_empty() {
        return true;
    }

    let mut prose = String::new();
    for s in senses {
        if !s.definition.is_empty() {
            if !prose.is_empty() {
                prose.push(' ');
            }
            prose.push_str(&s.definition);
        }
        for sub in &s.sub_senses {
            if !prose.is_empty() {
                prose.push(' ');
            }
            prose.push_str(&sub.definition);
        }
        if !s.quotes.is_empty() {
            return false;
        }
    }

    if prose.trim().is_empty() {
        return true;
    }

    let candidate = if let Some(p) = pos {
        if prose.starts_with("of ") || after_pos.trim_start().starts_with("of ") {
            format!("{p} {prose}")
        } else {
            prose
        }
    } else {
        prose
    };

    if !STUB_CLAUSE_RE.is_match(&candidate) {
        return false;
    }

    let stripped = STUB_CLAUSE_RE.replace_all(&candidate, " ");
    let remaining_alnum = stripped.chars().filter(|c| c.is_alphanumeric()).count();
    remaining_alnum < 10
}

fn build_bundle(
    headword: String,
    normalized: String,
    homographs: Vec<ParsedHomograph>,
    homograph_stubs: Vec<bool>,
    raw_text: String,
) -> ParsedEntryBundle {
    let sort_key = make_sort_key(&headword);
    let pronunciation = homographs.iter().find_map(|h| h.pronunciation.clone());

    let mut unique_pos = Vec::new();
    for h in &homographs {
        if let Some(pos) = h.part_of_speech.as_deref() {
            push_unique(&mut unique_pos, pos.to_string());
        }
    }
    let part_of_speech = (!unique_pos.is_empty()).then(|| unique_pos.join(", "));

    let sense_count: usize = homographs.iter().map(|h| h.senses.len()).sum();
    let quote_count: usize = homographs
        .iter()
        .flat_map(|h| &h.senses)
        .map(|s| s.quotes.len())
        .sum();
    let has_quote = quote_count > 0;
    let has_etymology = homographs
        .iter()
        .any(|h| h.etymology.as_ref().is_some_and(|e| !e.trim().is_empty()));
    let is_stub = homograph_stubs.iter().all(|&s| s);
    let has_syn_note = homographs.iter().any(|h| {
        h.synonym_note
            .as_ref()
            .is_some_and(|s| !s.trim().is_empty())
    });

    let has_evocative_tag = homographs
        .iter()
        .flat_map(|h| &h.senses)
        .any(|s| sense_has_evocative_tag(&s.labels));

    let all_proper_noun = compute_all_proper_noun(&homographs, sense_count);
    let only_narrow_technical = !has_quote
        && sense_count > 0
        && homographs
            .iter()
            .flat_map(|h| &h.senses)
            .all(sense_is_narrow_technical);

    let substantive_prose_len = homographs
        .iter()
        .zip(&homograph_stubs)
        .filter(|(_, is_h_stub)| !**is_h_stub)
        .map(|(h, _)| homograph_prose_len(h))
        .sum();

    let lead_definition =
        compute_lead_definition(&headword, &homographs, &homograph_stubs, &raw_text);

    ParsedEntryBundle {
        headword,
        normalized,
        sort_key,
        pronunciation,
        part_of_speech,
        lead_definition,
        homographs,
        raw_text,
        sense_count,
        has_quote,
        has_etymology,
        is_stub,
        substantive_prose_len,
        all_proper_noun,
        only_narrow_technical,
        has_evocative_tag,
        has_syn_note,
        quote_count,
    }
}

fn homograph_prose_len(h: &ParsedHomograph) -> usize {
    let mut len = 0usize;
    for s in &h.senses {
        len += s.definition.chars().count();
        for sub in &s.sub_senses {
            len += sub.definition.chars().count();
        }
    }
    if let Some(ref note) = h.synonym_note {
        len += note.chars().count();
    }
    len
}

fn compute_lead_definition(
    headword: &str,
    homographs: &[ParsedHomograph],
    homograph_stubs: &[bool],
    raw_text: &str,
) -> String {
    let find_first_sense_def = |only_non_stub: bool| -> Option<String> {
        for (h, &h_stub) in homographs.iter().zip(homograph_stubs) {
            if only_non_stub && h_stub {
                continue;
            }
            for s in &h.senses {
                if !s.definition.trim().is_empty() {
                    return Some(s.definition.clone());
                }
                if let Some(sub) = s.sub_senses.first()
                    && !sub.definition.trim().is_empty()
                {
                    return Some(sub.definition.clone());
                }
            }
        }
        None
    };

    if let Some(def) = find_first_sense_def(true).or_else(|| find_first_sense_def(false)) {
        return truncate_at_word_boundary(&def, LEAD_DEFINITION_MAX_CHARS);
    }

    let fallback_line = raw_text
        .lines()
        .map(collapse_whitespace)
        .find(|line| !line.is_empty() && !line.eq_ignore_ascii_case(headword))
        .or_else(|| {
            raw_text
                .lines()
                .map(collapse_whitespace)
                .find(|line| !line.is_empty())
        })
        .unwrap_or_default();

    truncate_at_word_boundary(&fallback_line, LEAD_DEFINITION_MAX_CHARS)
}

fn truncate_at_word_boundary(text: &str, max_chars: usize) -> String {
    let cleaned = collapse_whitespace(text);
    if cleaned.chars().count() <= max_chars {
        return cleaned;
    }

    let limit = max_chars.saturating_sub(1);
    let cut_byte = cleaned
        .char_indices()
        .nth(limit)
        .map_or(cleaned.len(), |(idx, _)| idx);
    let prefix = &cleaned[..cut_byte];

    let word_cut = match prefix.rfind(char::is_whitespace) {
        Some(ws_idx) if prefix[..ws_idx].chars().count() >= max_chars / 2 => &prefix[..ws_idx],
        _ => prefix,
    };

    let trimmed = word_cut
        .trim_end_matches(|c: char| c.is_whitespace() || matches!(c, ',' | ';' | ':' | '-'));
    format!("{trimmed}…")
}

fn expand_label_tokens(labels: &[String]) -> impl Iterator<Item = String> + '_ {
    labels.iter().flat_map(|raw| {
        raw.split(['&', ','])
            .map(|part| fold_alias(part.trim()))
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>()
    })
}

fn sense_has_evocative_tag(labels: &[String]) -> bool {
    expand_label_tokens(labels).any(|tok| {
        matches!(
            tok.as_str(),
            "poet" | "rhet" | "arch" | "mus" | "astron" | "naut" | "fig"
        )
    })
}

fn sense_is_narrow_technical(sense: &ParsedSense) -> bool {
    let tokens: Vec<String> = expand_label_tokens(&sense.labels).collect();
    !tokens.is_empty()
        && tokens.iter().all(|tok| {
            matches!(
                tok.as_str(),
                "chem"
                    | "zool"
                    | "bot"
                    | "anat"
                    | "min"
                    | "med"
                    | "paleon"
                    | "math"
                    | "mech"
                    | "org chem"
                    | "inorg chem"
                    | "phys chem"
                    | "comp anat"
            )
        })
}

fn compute_all_proper_noun(homographs: &[ParsedHomograph], sense_count: usize) -> bool {
    if sense_count == 0 {
        return !homographs.is_empty()
            && homographs.iter().all(|h| {
                h.part_of_speech
                    .as_deref()
                    .is_some_and(|p| matches!(p, "n. prop." | "prop. n."))
            });
    }

    homographs.iter().all(|h| {
        let pos_proper = h
            .part_of_speech
            .as_deref()
            .is_some_and(|p| matches!(p, "n. prop." | "prop. n."));
        h.senses
            .iter()
            .all(|s| pos_proper || sense_is_proper_noun(s))
    })
}

fn sense_is_proper_noun(sense: &ParsedSense) -> bool {
    let has_proper_tag = expand_label_tokens(&sense.labels).any(|tok| {
        tok.split_whitespace()
            .any(|word| matches!(word, "geog" | "myth" | "biog" | "script"))
    });
    if has_proper_tag {
        return true;
    }

    let def_lower = sense.definition.trim_start().to_ascii_lowercase();
    const PROPER_OPENERS: &[&str] = &[
        "a native of ",
        "an inhabitant of ",
        "one of a tribe",
        "one of a people",
        "a town ",
        "a river ",
        "a city of ",
        "a city in ",
        "a mountain of ",
        "a mountain in ",
        "an island of ",
        "an island in ",
        "a lake of ",
        "a lake in ",
        "a province of ",
        "a province in ",
    ];
    PROPER_OPENERS.iter().any(|p| def_lower.starts_with(p))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::stardict::RawStarDictRecord;

    #[test]
    fn parses_rich_websters_1913_entry() {
        let raw = RawStarDictRecord {
            headword: "Halcyon".into(),
            text: "\
Halcyon
   Hal\"cy*on, n. Etym: [L., fr. Gr. 'alkyw`n, the kingfisher.]

   1. (Zoöl.) A kingfisher.

   2. (Poet.) A fabled bird, identified with the kingfisher,
      which was supposed to breed in a nest floating on the sea
      at the winter solstice, and to charm the wind and waves
      so that the sea was specially calm during the period.
      \"And birds of calm sit brooding on the charmed wave.\" --Milton.

   Syn. -- Calm; peaceful; tranquil; undisturbed.
   [1913 Webster]"
                .into(),
            is_html: false,
        };

        let merged = parse_and_merge_records(&[raw]);
        assert_eq!(merged.len(), 1);
        let (entry, _) = &merged[0];
        assert_eq!(entry.headword, "Halcyon");
        assert_eq!(entry.normalized, "halcyon");
        assert_eq!(entry.homographs.len(), 1);
        let h = &entry.homographs[0];
        assert_eq!(h.pronunciation.as_deref(), Some("Hal\"cy*on"));
        assert_eq!(h.part_of_speech.as_deref(), Some("n."));
        assert!(h.etymology.as_deref().unwrap().contains("kingfisher"));
        assert_eq!(h.senses.len(), 2);
        assert_eq!(h.senses[0].labels, vec!["Zoöl."]);
        assert_eq!(h.senses[1].labels, vec!["Poet."]);
        assert_eq!(h.senses[1].quotes.len(), 1);
        assert_eq!(h.senses[1].quotes[0].author.as_deref(), Some("Milton"));
        assert!(h.synonyms.contains(&"Calm".to_string()));
        assert!(!entry.raw_text.contains("[1913 Webster]"));
        assert!(!entry.is_stub);
        assert!(entry.has_quote);
        assert!(entry.has_etymology);
        assert!(!entry.only_narrow_technical);
        assert!(entry.has_evocative_tag);
    }

    #[test]
    fn merges_multiple_homographs_for_same_headword() {
        let recs = vec![
            RawStarDictRecord {
                headword: "Light".into(),
                text: "Light, n.\n   1. The agent or force by the action of which objects are rendered visible.\n   [1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Light".into(),
                text: "Light, a.\n   1. Having little weight; not heavy.\n   [1913 Webster]".into(),
                is_html: false,
            },
        ];
        let merged = parse_and_merge_records(&recs);
        assert_eq!(merged.len(), 1);
        let (entry, indices) = &merged[0];
        assert_eq!(indices, &vec![0, 1]);
        assert_eq!(entry.homographs.len(), 2);
        assert_eq!(entry.homographs[0].part_of_speech.as_deref(), Some("n."));
        assert_eq!(entry.homographs[1].part_of_speech.as_deref(), Some("a."));
    }

    #[test]
    fn detects_stub_cross_references_and_inflections() {
        let stub1 = RawStarDictRecord {
            headword: "Adown".into(),
            text: "Adown, prep. See Down.\n[1913 Webster]".into(),
            is_html: false,
        };
        let stub2 = RawStarDictRecord {
            headword: "Walked".into(),
            text: "Walked, imp. & p. p. of Walk.\n[1913 Webster]".into(),
            is_html: false,
        };
        let merged = parse_and_merge_records(&[stub1, stub2]);
        assert!(merged[0].0.is_stub);
        assert_eq!(merged[0].0.homographs[0].cross_references, vec!["Down"]);
        assert!(merged[1].0.is_stub);
    }

    #[test]
    fn normalizes_unicode_and_diacritics() {
        assert_eq!(normalize_headword("  Café  "), "café");
        assert_eq!(fold_alias("Café-au-lait"), "cafe au lait");
        assert_eq!(make_sort_key("Élan"), "elan");
    }

    #[test]
    fn parses_html_entries_and_decodes_entities() {
        let raw = RawStarDictRecord {
            headword: "Lapis".into(),
            text: "<p><b>La\"pis</b>, <i>n.</i> Etym: [L., a stone &amp; gem.]</p><div>1. (Min.) A stone; &quot;precious&quot; &lt;variant&gt; &#39;stone&#39;.&nbsp;<br/>[1913 Webster; rev. 1]</div>".into(),
            is_html: true,
        };
        let merged = parse_and_merge_records(&[raw]);
        assert_eq!(merged.len(), 1);
        let (entry, _) = &merged[0];
        assert_eq!(entry.pronunciation.as_deref(), Some("La\"pis"));
        assert_eq!(entry.part_of_speech.as_deref(), Some("n."));
        assert_eq!(
            entry.homographs[0].etymology.as_deref(),
            Some("L., a stone & gem.")
        );
        assert_eq!(entry.homographs[0].senses.len(), 1);
        assert_eq!(entry.homographs[0].senses[0].labels, vec!["Min."]);
        assert!(
            entry.homographs[0].senses[0]
                .definition
                .contains("\"precious\" <variant> 'stone'.")
        );
        assert!(!entry.raw_text.contains("[1913 Webster"));
        assert!(!entry.raw_text.contains("<p>"));
    }

    #[test]
    fn parses_sub_senses_multiline_etymology_quotes_and_syn_note() {
        let raw = RawStarDictRecord {
            headword: "Courage".into(),
            text: "\
Cour\"age, n. Etym: [OE. corage, OF. corage, F. courage,
   fr. L. cor heart [akin to E. heart].]

   1. Heart; spirit; inclination.
      (a) Bravery in facing danger.
      (b) Calmness of mind under trial.
      And all the air a solemn stillness holds.
                                          --Gray.

   2. (Fig.) Inner strength of will.
      a. Steadfast resolve.
      b. Endurance without fear.

   Syn. -- Bravery; valor; intrepidity. -- Courage is that firmness
   of spirit which meets danger without fear; bravery is more of
   a constitutional quality.
   [1913 Webster]"
                .into(),
            is_html: false,
        };

        let merged = parse_and_merge_records(&[raw]);
        assert_eq!(merged.len(), 1);
        let (entry, _) = &merged[0];
        let h = &entry.homographs[0];
        assert_eq!(
            h.etymology.as_deref(),
            Some("OE. corage, OF. corage, F. courage, fr. L. cor heart [akin to E. heart].")
        );
        assert_eq!(h.senses.len(), 2);
        assert_eq!(h.senses[0].sub_senses.len(), 2);
        assert_eq!(h.senses[0].sub_senses[0].label, "a");
        assert!(
            h.senses[0].sub_senses[0]
                .definition
                .contains("Bravery in facing danger")
        );
        assert_eq!(h.senses[0].sub_senses[1].label, "b");
        assert_eq!(h.senses[0].quotes.len(), 1);
        assert_eq!(h.senses[0].quotes[0].author.as_deref(), Some("Gray"));
        assert!(
            h.senses[0].quotes[0]
                .text
                .contains("solemn stillness holds")
        );
        assert_eq!(h.senses[1].labels, vec!["Fig."]);
        assert_eq!(h.senses[1].sub_senses.len(), 2);
        assert_eq!(h.senses[1].sub_senses[0].label, "a");
        assert_eq!(h.senses[1].sub_senses[1].label, "b");
        assert_eq!(h.synonyms, vec!["Bravery", "valor", "intrepidity"]);
        assert!(
            h.synonym_note
                .as_deref()
                .unwrap()
                .contains("firmness of spirit")
        );
        assert!(entry.has_syn_note);
        assert!(entry.has_evocative_tag);
        assert_eq!(entry.sense_count, 2);
        assert_eq!(entry.quote_count, 1);
    }

    #[test]
    fn computes_proper_noun_technical_evocative_and_lead_definition_flags() {
        let chem = RawStarDictRecord {
            headword: "Methylamine".into(),
            text: "Methylamine, n. 1. (Chem.) A colorless gaseous compound analogous to ammonia, obtained by the distillation of certain organic bases and salts.\n[1913 Webster]".into(),
            is_html: false,
        };
        let geog = RawStarDictRecord {
            headword: "Venetian".into(),
            text: "Venetian, n. 1. (Geog.) A native of Venice, the celebrated maritime city built upon islands in a lagoon of the Adriatic Sea.\n[1913 Webster]".into(),
            is_html: false,
        };
        let mixed_geog = RawStarDictRecord {
            headword: "Bohemian".into(),
            text: "Bohemian, n. 1. (Geog.) A native of Bohemia.\n2. An artist or literary person who leads a free, unconventional life.\n[1913 Webster]".into(),
            is_html: false,
        };
        let long_def = "word ".repeat(60);
        let verbose = RawStarDictRecord {
            headword: "Verbose".into(),
            text: format!("Verbose, a. 1. {long_def}\n[1913 Webster]"),
            is_html: false,
        };

        let merged = parse_and_merge_records(&[chem, geog, mixed_geog, verbose]);
        assert_eq!(merged.len(), 4);
        assert!(merged[0].0.only_narrow_technical);
        assert!(!merged[0].0.all_proper_noun);
        assert!(merged[1].0.all_proper_noun);
        assert!(!merged[1].0.only_narrow_technical);
        assert!(!merged[2].0.all_proper_noun);
        assert!(merged[3].0.lead_definition.chars().count() <= 221);
        assert!(merged[3].0.lead_definition.ends_with('…'));
    }

    #[test]
    fn merges_case_variants_preferring_non_stub_headword_and_collects_cross_refs() {
        let recs = vec![
            RawStarDictRecord {
                headword: "alchymy".into(),
                text: "alchymy, n. Var. of Alchemy. Cf. Chemistry. Same as Alchimy.\n[1913 Webster]".into(),
                is_html: false,
            },
            RawStarDictRecord {
                headword: "Alchymy".into(),
                text: "Al*chy\"my, n. 1. (Arch.) The ancient form of chemistry seeking transmutation of base metals into gold.\n[1913 Webster]".into(),
                is_html: false,
            },
        ];

        let merged = parse_and_merge_records(&recs);
        assert_eq!(merged.len(), 1);
        let (entry, indices) = &merged[0];
        assert_eq!(indices, &vec![0, 1]);
        assert_eq!(entry.headword, "Alchymy");
        assert!(!entry.is_stub);
        assert_eq!(
            entry.homographs[0].cross_references,
            vec!["Alchemy", "Chemistry", "Alchimy"]
        );
        assert!(entry.has_evocative_tag);
        assert!(entry.substantive_prose_len > 50);
    }

    #[test]
    fn handles_irregular_entries_and_apostrophe_headwords_cleanly() {
        let oclock = RawStarDictRecord {
            headword: "O'clock".into(),
            text: "O'clock, adv. According to the clock; by the clock.\n[1913 Webster]".into(),
            is_html: false,
        };
        let irregular = RawStarDictRecord {
            headword: "Æolian".into(),
            text: "Æolian\n   Pertaining to Æolus, god of the winds.\n[1913 Webster]".into(),
            is_html: false,
        };
        let empty = RawStarDictRecord {
            headword: "Blank".into(),
            text: "[1913 Webster]".into(),
            is_html: false,
        };

        let merged = parse_and_merge_records(&[oclock, irregular, empty]);
        assert_eq!(merged.len(), 3);
        assert_eq!(merged[0].0.pronunciation, None);
        assert_eq!(merged[0].0.part_of_speech.as_deref(), Some("adv."));
        assert_eq!(merged[0].0.homographs[0].senses.len(), 1);
        assert_eq!(merged[1].0.sort_key, "aeolian");
        assert!(!merged[1].0.lead_definition.is_empty());
        assert!(merged[2].0.is_stub);
        assert_eq!(merged[2].0.substantive_prose_len, 0);

        let json = serde_json::to_string(&merged[0].0).unwrap();
        let decoded: ParsedEntryBundle = serde_json::from_str(&json).unwrap();
        assert_eq!(decoded, merged[0].0);
    }

    #[test]
    fn parses_apricity_inflection_headers_inline_senses_and_non_stub_cross_refs() {
        let apricity = RawStarDictRecord {
            headword: "Apricity".into(),
            text: "Apricity, n. Etym: [L. apricitas.] 1. The warmth of the sun in winter, a genial and cheering mildness of weather.\n2. (Poet.) Bright winter sunshine felt upon sheltered stone.\n\"Sweet apricity of December noons.\" --Cockeram.\n[1913 Webster]".into(),
            is_html: false,
        };
        let child = RawStarDictRecord {
            headword: "Child".into(),
            text: "Child, n.; pl. Children.\n   1. A son or daughter; a young person. \"The child is father of the man.\" --Wordsworth. Cf. Gr. word.\n[1913 Webster]".into(),
            is_html: false,
        };
        let aback = RawStarDictRecord {
            headword: "Aback".into(),
            text: "Aback, adv. Toward the back; backward. See Back.\n[1913 Webster]".into(),
            is_html: false,
        };
        let inline = RawStarDictRecord {
            headword: "Brief".into(),
            text: "Brief, a. 1. Short in duration. 2. Concise in expression. \"Brevity is the soul of wit.\" --Sir W. Scott.\n[1913 Webster]".into(),
            is_html: false,
        };

        let merged = parse_and_merge_records(&[apricity, child, aback, inline]);
        assert_eq!(merged.len(), 4);

        let a = &merged[0].0;
        assert_eq!(a.sense_count, 2);
        assert!(a.substantive_prose_len >= 120);
        assert!(a.has_quote);
        assert!(a.has_etymology);
        assert!(a.has_evocative_tag);
        assert!(!a.is_stub);

        let c = &merged[1].0;
        assert_eq!(c.homographs[0].senses.len(), 1);
        assert_eq!(c.homographs[0].senses[0].number.as_deref(), Some("1"));
        assert!(c.homographs[0].cross_references.is_empty());

        let ab = &merged[2].0;
        assert!(!ab.is_stub);
        assert_eq!(ab.homographs[0].cross_references, vec!["Back"]);

        let br = &merged[3].0;
        assert_eq!(br.homographs[0].senses.len(), 2);
        assert_eq!(
            br.homographs[0].senses[1].quotes[0].author.as_deref(),
            Some("Sir W. Scott")
        );
    }
}
