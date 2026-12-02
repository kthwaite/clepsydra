use crate::ParsedEntryBundle;
use crate::parser::fold_alias;
use chrono::NaiveDate;
use flate2::read::GzDecoder;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::io::Read;

/// Default deterministic PRNG seed for shuffling WOTD pools across devices.
pub const DEFAULT_WOTD_SEED: u64 = 0x1913_C1E9_57D4_A110;

const MIN_HEADWORD_CHARS: usize = 4;
const MAX_HEADWORD_WORDS: usize = 2;
const MIN_PROSE_LEN: usize = 120;

const BUNDLED_FREQ_GZ: &[u8] = include_bytes!("../data/freq_en.txt.gz");

const CADENCE: [WotdBand; 10] = [
    WotdBand::MidTail,
    WotdBand::MidTail,
    WotdBand::Familiar,
    WotdBand::MidTail,
    WotdBand::RareGem,
    WotdBand::MidTail,
    WotdBand::MidTail,
    WotdBand::Familiar,
    WotdBand::MidTail,
    WotdBand::RareGem,
];

/// Exact-token matches for historical racial/ethnic slurs where substring/prefix
/// matching would collide with unrelated words (e.g. `spic` vs `perspicacious`,
/// `injun` vs `injunction`, `nigga` vs `niggard`, `beaner` vs `beanery`).
const SLUR_EXACT_WORDS: &[&str] = &[
    "beaner", "beaners", "chinaman", "chinamen", "chink", "chinks", "coon", "coons", "dago",
    "dagos", "dagoes", "darkey", "darkeys", "darkie", "darkies", "darky", "gook", "gooks", "hebe",
    "hebes", "honkey", "honkeys", "honkie", "honkies", "honky", "injun", "injuns", "kaffir",
    "kaffirs", "kafir", "kafirs", "kike", "kikes", "kraut", "krauts", "mick", "micks", "nigga",
    "niggas", "niggaz", "paki", "pakis", "spic", "spics", "spick", "spicks", "squaw", "squaws",
    "whitey", "whiteys", "wog", "wogs", "wop", "wops", "yid", "yids",
];

/// Unambiguous stem prefixes for 1913-era racial/ethnic slurs and their inflections.
const SLUR_PREFIX_STEMS: &[&str] = &[
    "blackamoor",
    "bohunk",
    "cameljockey",
    "coolie",
    "golliwog",
    "jigaboo",
    "jiggaboo",
    "mulatto",
    "negress",
    "negro",
    "nigger",
    "octoroon",
    "piccaninny",
    "pickaninny",
    "polack",
    "quadroon",
    "raghead",
    "redskin",
    "sambo",
    "sheeny",
    "slanteye",
    "slopehead",
    "tarbaby",
    "towelhead",
    "wetback",
    "zipperhead",
];

/// Stratified Zipf familiarity band for Word of the Day selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WotdBand {
    Familiar,
    MidTail,
    RareGem,
}

impl WotdBand {
    /// Returns the canonical snake_case identifier for storage and API serialization.
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::Familiar => "familiar",
            Self::MidTail => "mid_tail",
            Self::RareGem => "rare_gem",
        }
    }

    /// Parses a snake_case band identifier (`"familiar"`, `"mid_tail"`, `"rare_gem"`).
    #[allow(clippy::should_implement_trait)]
    pub fn from_str(s: &str) -> Option<Self> {
        match s {
            "familiar" => Some(Self::Familiar),
            "mid_tail" => Some(Self::MidTail),
            "rare_gem" => Some(Self::RareGem),
            _ => None,
        }
    }

    const fn salt(self) -> u64 {
        match self {
            Self::Familiar => 0xA1E7_5B4C_92D3_6F01,
            Self::MidTail => 0xD4C2_817E_3B9A_4567,
            Self::RareGem => 0x7F31_96A8_C5E2_1049,
        }
    }

    const fn random_weight(self) -> u64 {
        match self {
            Self::MidTail => 60,
            Self::Familiar => 20,
            Self::RareGem => 20,
        }
    }
}

/// Candidate entry classified into a WOTD band with its prose richness score.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct WotdCandidate {
    pub entry_index: usize,
    pub band: WotdBand,
    pub richness_score: f64,
}

/// 1-based corpus frequency rank table for English words.
#[derive(Debug, Clone)]
pub struct FrequencyTable {
    ranks: HashMap<String, u32>,
}

impl FrequencyTable {
    /// Loads and decompresses the bundled ~50k English word frequency table.
    pub fn bundled() -> Self {
        let mut decoder = GzDecoder::new(BUNDLED_FREQ_GZ);
        let mut text = String::new();
        decoder
            .read_to_string(&mut text)
            .expect("bundled freq_en.txt.gz must be valid gzipped UTF-8");

        let mut ranks = HashMap::with_capacity(50_000);
        let mut next_rank = 1_u32;
        for line in text.lines() {
            let trimmed = line.trim().trim_start_matches('\u{feff}');
            let Some(word) = trimmed.split_whitespace().next() else {
                continue;
            };
            ranks.entry(word.to_string()).or_insert_with(|| {
                let rank = next_rank;
                next_rank = next_rank.saturating_add(1);
                rank
            });
        }

        Self { ranks }
    }

    /// Returns the 1-based frequency rank for a normalized lowercase word, if known.
    pub fn rank(&self, normalized_word: &str) -> Option<u32> {
        self.ranks.get(normalized_word).copied()
    }

    /// Number of ranked words in the frequency table.
    pub fn len(&self) -> usize {
        self.ranks.len()
    }

    /// Returns true if the frequency table contains no words.
    pub fn is_empty(&self) -> bool {
        self.ranks.is_empty()
    }
}

/// Computes the Webster's 1913 prose richness score for an entry.
pub fn score_richness(entry: &ParsedEntryBundle) -> f64 {
    let mut score = 0.0;

    if entry.has_quote {
        score += 3.0;
        if entry.quote_count >= 2 {
            score += 0.5;
        }
    }
    if entry.has_syn_note {
        score += 2.0;
    }
    if entry.has_etymology {
        score += 1.5;
    }

    score += match entry.substantive_prose_len {
        160..=600 => 2.0,
        120..=159 | 601..=1400 => 1.2,
        1401..=2500 => 0.6,
        _ => 0.0,
    };

    score += match entry.sense_count {
        2..=6 => 1.5,
        1 | 7..=12 => 0.5,
        _ => 0.0,
    };

    if entry.has_evocative_tag {
        score += 1.0;
    }

    score
}

/// Returns true if an entry passes all WOTD editorial, structural, and safety gates.
pub fn is_eligible(entry: &ParsedEntryBundle) -> bool {
    if entry.is_stub
        || entry.all_proper_noun
        || entry.only_narrow_technical
        || entry.substantive_prose_len < MIN_PROSE_LEN
    {
        return false;
    }

    let headword = entry.headword.trim();
    if headword.chars().count() < MIN_HEADWORD_CHARS
        || headword.contains('.')
        || headword.starts_with('-')
        || headword.ends_with('-')
        || headword.chars().any(char::is_numeric)
    {
        return false;
    }

    let mut has_alpha = false;
    let mut all_upper = true;
    for ch in headword.chars() {
        if ch.is_alphabetic() {
            has_alpha = true;
            if !ch.is_uppercase() {
                all_upper = false;
            }
        }
    }
    if !has_alpha || all_upper {
        return false;
    }

    let word_count = headword.split_whitespace().count();
    if word_count == 0 || word_count > MAX_HEADWORD_WORDS {
        return false;
    }

    !is_denylisted(&entry.normalized)
}

/// Classifies an eligible entry into a Zipf band and returns `(band, richness_score)`.
pub fn classify_band(entry: &ParsedEntryBundle, freq: &FrequencyTable) -> Option<(WotdBand, f64)> {
    if !is_eligible(entry) {
        return None;
    }

    let score = score_richness(entry);
    match freq.rank(&entry.normalized) {
        Some(rank) if rank < 400 => None,
        Some(400..=3_000) => (score >= 4.0).then_some((WotdBand::Familiar, score)),
        Some(3_001..=45_000) => (score >= 3.0).then_some((WotdBand::MidTail, score)),
        Some(_) | None => {
            let qualifies = score >= 5.0
                && (entry.has_quote || (entry.has_etymology && entry.substantive_prose_len >= 200));
            qualifies.then_some((WotdBand::RareGem, score))
        }
    }
}

/// Partitions entries into WOTD bands and deterministically shuffles each band with `seed`.
pub fn build_wotd_pools(
    entries: &[ParsedEntryBundle],
    freq: &FrequencyTable,
    seed: u64,
) -> HashMap<WotdBand, Vec<usize>> {
    let mut pools: HashMap<WotdBand, Vec<usize>> = HashMap::from([
        (WotdBand::Familiar, Vec::new()),
        (WotdBand::MidTail, Vec::new()),
        (WotdBand::RareGem, Vec::new()),
    ]);

    for (entry_index, entry) in entries.iter().enumerate() {
        if let Some((band, _score)) = classify_band(entry, freq)
            && let Some(bucket) = pools.get_mut(&band)
        {
            bucket.push(entry_index);
        }
    }

    for (&band, indices) in &mut pools {
        indices.sort_unstable();
        let mut rng = SplitMix64::new(seed ^ band.salt());
        fisher_yates_shuffle(indices, &mut rng);
    }

    pools
}

/// Resolves the deterministic `(band, slot)` for a calendar date on the 60/20/20 cadence.
pub fn band_and_slot_for_date(
    date: NaiveDate,
    pool_sizes: &HashMap<WotdBand, usize>,
) -> Option<(WotdBand, usize)> {
    let epoch = NaiveDate::from_ymd_opt(2026, 1, 1)?;
    let day_index = i128::from((date - epoch).num_days());
    let cycle = day_index.div_euclid(10);
    let rem = day_index.rem_euclid(10) as usize;
    let preferred = CADENCE[rem];

    let (band, pool_size) = resolve_non_empty_band(preferred, pool_sizes)?;

    let slot = if band == preferred {
        let per_cycle = CADENCE.iter().filter(|&&b| b == band).count() as i128;
        let before_in_cycle = CADENCE[..rem].iter().filter(|&&b| b == band).count() as i128;
        let occurrence = cycle * per_cycle + before_in_cycle;
        occurrence.rem_euclid(pool_size as i128) as usize
    } else {
        day_index.rem_euclid(pool_size as i128) as usize
    };

    Some((band, slot))
}

/// Samples a `(band, slot)` weighted 60/20/20 across non-empty pools using `rng_seed`.
pub fn pick_random_band_and_slot(
    rng_seed: u64,
    pool_sizes: &HashMap<WotdBand, usize>,
) -> Option<(WotdBand, usize)> {
    let mut candidates: Vec<(WotdBand, usize, u64)> = Vec::with_capacity(3);
    let mut total_weight = 0_u64;

    for band in [WotdBand::MidTail, WotdBand::Familiar, WotdBand::RareGem] {
        if let Some(&size) = pool_sizes.get(&band)
            && size > 0
        {
            let weight = band.random_weight();
            total_weight += weight;
            candidates.push((band, size, weight));
        }
    }

    if total_weight == 0 {
        return None;
    }

    let mut rng = SplitMix64::new(rng_seed);
    let band_roll = uniform_u64(&mut rng, total_weight);

    let mut cumulative = 0_u64;
    let mut chosen = (candidates[0].0, candidates[0].1);
    for (band, size, weight) in candidates {
        cumulative += weight;
        if band_roll < cumulative {
            chosen = (band, size);
            break;
        }
    }

    let slot = uniform_u64(&mut rng, chosen.1 as u64) as usize;
    Some((chosen.0, slot))
}

fn is_denylisted(normalized: &str) -> bool {
    let folded = fold_alias(normalized);
    let compact: String = folded.chars().filter(|c| !c.is_whitespace()).collect();

    if !compact.is_empty() && token_matches_slur(&compact) {
        return true;
    }
    folded.split_whitespace().any(token_matches_slur)
}

fn token_matches_slur(token: &str) -> bool {
    SLUR_EXACT_WORDS.contains(&token)
        || SLUR_PREFIX_STEMS.iter().any(|stem| token.starts_with(stem))
}

fn resolve_non_empty_band(
    preferred: WotdBand,
    pool_sizes: &HashMap<WotdBand, usize>,
) -> Option<(WotdBand, usize)> {
    if let Some(&size) = pool_sizes.get(&preferred)
        && size > 0
    {
        return Some((preferred, size));
    }
    for candidate in [WotdBand::MidTail, WotdBand::Familiar, WotdBand::RareGem] {
        if let Some(&size) = pool_sizes.get(&candidate)
            && size > 0
        {
            return Some((candidate, size));
        }
    }
    None
}

struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    const fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }
}

fn uniform_u64(rng: &mut SplitMix64, upper_exclusive: u64) -> u64 {
    debug_assert!(upper_exclusive > 0);
    (((u128::from(rng.next_u64())) * u128::from(upper_exclusive)) >> 64) as u64
}

fn fisher_yates_shuffle<T>(slice: &mut [T], rng: &mut SplitMix64) {
    for i in (1..slice.len()).rev() {
        let j = uniform_u64(rng, (i + 1) as u64) as usize;
        slice.swap(i, j);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::parser::parse_and_merge_records;
    use crate::stardict::RawStarDictRecord;
    use std::collections::HashSet;

    fn make_entry(headword: &str, body: &str) -> ParsedEntryBundle {
        let rec = RawStarDictRecord {
            headword: headword.into(),
            text: body.into(),
            is_html: false,
        };
        parse_and_merge_records(&[rec]).pop().unwrap().0
    }

    fn make_synthetic_bundle(
        headword: &str,
        prose_len: usize,
        sense_count: usize,
        has_etymology: bool,
        quote_count: usize,
        has_syn_note: bool,
        has_evocative_tag: bool,
    ) -> ParsedEntryBundle {
        let mut bundle = make_entry(
            headword,
            &format!("{headword}, n. 1. {}\n[1913 Webster]", "word ".repeat(30)),
        );
        bundle.sense_count = sense_count;
        bundle.has_etymology = has_etymology;
        bundle.quote_count = quote_count;
        bundle.has_quote = quote_count > 0;
        bundle.has_syn_note = has_syn_note;
        bundle.has_evocative_tag = has_evocative_tag;
        bundle.substantive_prose_len = prose_len;
        bundle
    }

    #[test]
    fn wotd_band_serde_and_string_roundtrip() {
        let cases = [
            (WotdBand::Familiar, "familiar", "\"familiar\""),
            (WotdBand::MidTail, "mid_tail", "\"mid_tail\""),
            (WotdBand::RareGem, "rare_gem", "\"rare_gem\""),
        ];
        for (band, raw, json_literal) in cases {
            assert_eq!(band.as_str(), raw);
            assert_eq!(WotdBand::from_str(raw), Some(band));
            assert_eq!(serde_json::to_string(&band).unwrap(), json_literal);
            assert_eq!(
                serde_json::from_str::<WotdBand>(json_literal).unwrap(),
                band
            );
        }
        assert_eq!(WotdBand::from_str(""), None);
        assert_eq!(WotdBand::from_str("unknown"), None);
    }

    #[test]
    fn bundled_frequency_table_loads_and_ranks_expected_bands() {
        let freq = FrequencyTable::bundled();
        assert!(freq.len() >= 45_000);
        assert!(!freq.is_empty());
        // Top glue words have rank < 400
        assert_eq!(freq.rank("the"), Some(1));
        // Familiar poetic words fall around rank 400..=3000 or mid-tail
        assert!(freq.rank("shadow").unwrap() >= 400);
        assert!(freq.rank("shadow").unwrap() <= 10_000);
        // Rare 1913 gems are > 45_000 or absent
        assert!(freq.rank("apricity").is_none_or(|r| r > 45_000));
        // Exact boundary words in SymSpell top-50k
        assert_eq!(freq.rank("sale"), Some(399));
        assert_eq!(freq.rank("around"), Some(400));
        assert_eq!(freq.rank("diseases"), Some(3000));
        assert_eq!(freq.rank("concerning"), Some(3001));
        assert_eq!(freq.rank("prescient"), Some(45_000));
        assert_eq!(freq.rank("instilling"), Some(45_001));
    }

    #[test]
    fn eligibility_filters_stubs_jargon_proper_nouns_short_and_denylist() {
        let stub = make_entry("Adown", "Adown, prep. See Down.\n[1913 Webster]");
        assert!(!is_eligible(&stub));

        let short = make_entry(
            "Cat",
            "Cat, n. 1. A domesticated feline quadruped with soft fur and sharp retractile claws, much kept in dwelling houses to catch mice and rats.\n[1913 Webster]",
        );
        assert!(short.substantive_prose_len >= 120);
        assert!(!is_eligible(&short));

        let chem = make_entry(
            "Methylamine",
            "Methylamine, n. 1. (Chem.) A colorless gaseous alkaline compound analogous to ammonia, obtained by the distillation of certain organic bases and salts.\n[1913 Webster]",
        );
        assert!(chem.substantive_prose_len >= 120);
        assert!(chem.only_narrow_technical);
        assert!(!is_eligible(&chem));

        let geog = make_entry(
            "Venetian",
            "Venetian, n. 1. (Geog.) A native or inhabitant of Venice, the celebrated maritime city built upon islands in a tranquil lagoon of the Adriatic Sea.\n[1913 Webster]",
        );
        assert!(geog.substantive_prose_len >= 120);
        assert!(geog.all_proper_noun);
        assert!(!is_eligible(&geog));

        let slur = make_entry(
            "Pickaninny",
            "Pickaninny, n. Etym: [Pg. pequenino.] 1. A historical racial slur entry from early twentieth-century editions with more than enough prose length to otherwise pass every structural and length check.\n[1913 Webster]",
        );
        assert!(slur.substantive_prose_len >= 120);
        assert!(!is_eligible(&slur));

        let slur_short_stem = make_entry(
            "Dago",
            "Dago, n. 1. A historical derogatory epithet with substantial prose attached here so that only the denylist should block it from WOTD surfacing.\n[1913 Webster]",
        );
        assert!(slur_short_stem.substantive_prose_len >= 120);
        assert!(!is_eligible(&slur_short_stem));

        let slur_injun = make_entry(
            "Injun",
            "Injun, n. 1. A historical derogatory epithet with substantial prose attached here so that only the denylist should block it from WOTD surfacing.\n[1913 Webster]",
        );
        assert!(slur_injun.substantive_prose_len >= 120);
        assert!(!is_eligible(&slur_injun));

        let slur_nigga = make_entry(
            "Nigga",
            "Nigga, n. 1. A historical derogatory epithet with substantial prose attached here so that only the denylist should block it from WOTD surfacing.\n[1913 Webster]",
        );
        assert!(slur_nigga.substantive_prose_len >= 120);
        assert!(!is_eligible(&slur_nigga));

        let innocent_perspicacious = make_entry(
            "Perspicacious",
            "Perspicacious, a. Etym: [L. perspicax.] 1. Quick-sighted; of acute discernment; keen in understanding subtle distinctions, clear insights, and hidden relations across complex thoughts.\n[1913 Webster]",
        );
        assert!(innocent_perspicacious.substantive_prose_len >= 120);
        assert!(is_eligible(&innocent_perspicacious));

        let innocent_squawk = make_entry(
            "Squawk",
            "Squawk, v. i. 1. To utter a shrill, harsh, and discordant scream or outcry, as a frightened duck or startled marsh fowl rising suddenly into the morning mist.\n[1913 Webster]",
        );
        assert!(innocent_squawk.substantive_prose_len >= 120);
        assert!(is_eligible(&innocent_squawk));

        let innocent_injunction = make_entry(
            "Injunction",
            "Injunction, n. Etym: [L. injunctio.] 1. The act of enjoining; a solemn command or authoritative precept; in law, a judicial writ requiring a party to refrain from a particular act.\n[1913 Webster]",
        );
        assert!(innocent_injunction.substantive_prose_len >= 120);
        assert!(is_eligible(&innocent_injunction));

        let innocent_niggard = make_entry(
            "Niggard",
            "Niggard, n. 1. A person meanly close and covetous; one who is stingy and reluctant to spend or share even out of abundant stores; a parsimonious miser.\n[1913 Webster]",
        );
        assert!(innocent_niggard.substantive_prose_len >= 120);
        assert!(is_eligible(&innocent_niggard));

        let innocent_niggardly = make_entry(
            "Niggardly",
            "Niggardly, a. 1. Meanly covetous or avaricious in dealing with others; sordidly parsimonious and sparing in small sums, gifts, or common courtesies.\n[1913 Webster]",
        );
        assert!(innocent_niggardly.substantive_prose_len >= 120);
        assert!(is_eligible(&innocent_niggardly));

        let innocent_beanery = make_entry(
            "Beanery",
            "Beanery, n. 1. A plain and inexpensive eating house or lunchroom where baked beans and simple fare are served briskly to passing travelers.\n[1913 Webster]",
        );
        assert!(innocent_beanery.substantive_prose_len >= 120);
        assert!(is_eligible(&innocent_beanery));

        let rich = make_entry(
            "Apricity",
            "Apricity, n. Etym: [L. apricitas.] 1. The warmth of the sun in winter, a genial and cheering mildness of weather.\n2. (Poet.) Bright winter sunshine felt upon sheltered stone.\n\"Sweet apricity of December noons.\" --Cockeram.\n[1913 Webster]",
        );
        assert!(is_eligible(&rich));
    }

    #[test]
    fn eligibility_filters_digits_abbreviations_affixes_caps_phrases_and_short_prose() {
        let rich_body = |hw: &str| {
            format!(
                "{hw}, n. 1. A sufficiently long literary definition describing a subtle atmospheric phenomenon across winter hills and tranquil coastal meadows.\n[1913 Webster]"
            )
        };

        let digits = make_entry("Catch22", &rich_body("Catch22"));
        assert!(!is_eligible(&digits));

        let abbrev = make_entry("U.S.A.", &rich_body("U.S.A."));
        assert!(!is_eligible(&abbrev));

        let prefix_affix = make_entry("pseudo-", &rich_body("pseudo-"));
        assert!(!is_eligible(&prefix_affix));

        let suffix_affix = make_entry("-tion", &rich_body("-tion"));
        assert!(!is_eligible(&suffix_affix));

        let all_caps = make_entry("NATO", &rich_body("NATO"));
        assert!(!is_eligible(&all_caps));

        let three_words = make_entry("Will o wisp", &rich_body("Will o wisp"));
        assert!(!is_eligible(&three_words));

        let short_prose = make_entry(
            "Brevity",
            "Brevity, n. 1. Concise expression in few words.\n[1913 Webster]",
        );
        assert!(!is_eligible(&short_prose));

        let two_words = make_entry("Lapis lazuli", &rich_body("Lapis lazuli"));
        assert!(is_eligible(&two_words));

        let internal_hyphen = make_entry("Well-nigh", &rich_body("Well-nigh"));
        assert!(is_eligible(&internal_hyphen));
    }

    #[test]
    fn richness_scoring_rewards_quotes_syn_notes_etymology_sweet_spot_and_evocative_tags() {
        // Minimal baseline: 120 chars (+1.2), 1 sense (+0.5), no quote/syn/etym/evocative = 1.7
        let baseline = make_synthetic_bundle("Vellum", 120, 1, false, 0, false, false);
        assert!((score_richness(&baseline) - 1.7).abs() < 1e-9);

        // Sweet spot prose 160..=600 (+2.0), 2..=6 senses (+1.5), 1 quote (+3.0), syn (+2.0), etym (+1.5), evocative (+1.0) = 11.0
        let peak_one_quote = make_synthetic_bundle("Halcyon", 320, 3, true, 1, true, true);
        assert!((score_richness(&peak_one_quote) - 11.0).abs() < 1e-9);

        // 2+ quotes adds +0.5 bonus -> 11.5
        let peak_two_quotes = make_synthetic_bundle("Halcyon", 320, 3, true, 2, true, true);
        assert!((score_richness(&peak_two_quotes) - 11.5).abs() < 1e-9);

        // Mid-long prose 601..=1400 (+1.2), 7..=12 senses (+0.5)
        let mid_long = make_synthetic_bundle("Tempest", 900, 8, false, 0, false, false);
        assert!((score_richness(&mid_long) - 1.7).abs() < 1e-9);

        // Very long prose 1401..=2500 (+0.6), >12 senses (+0.0)
        let very_long = make_synthetic_bundle("Strike", 1800, 15, false, 0, false, false);
        assert!((score_richness(&very_long) - 0.6).abs() < 1e-9);

        // Sprawling >2500 (+0.0), >12 senses (+0.0)
        let sprawling = make_synthetic_bundle("Make", 3000, 20, false, 0, false, false);
        assert!((score_richness(&sprawling) - 0.0).abs() < 1e-9);
    }

    #[test]
    fn classify_band_enforces_top_400_exclusion_thresholds_and_rare_gem_gate() {
        let freq = FrequencyTable::bundled();

        // Rank 399 (< 400): excluded even with peak richness
        let top_glue = make_synthetic_bundle("Sale", 300, 3, true, 2, true, true);
        assert_eq!(classify_band(&top_glue, &freq), None);

        // Rank 400 (Familiar band): needs score >= 4.0
        let familiar_low = make_synthetic_bundle("Around", 300, 3, false, 0, false, false); // 2.0 + 1.5 = 3.5 < 4.0
        assert_eq!(classify_band(&familiar_low, &freq), None);

        let familiar_ok = make_synthetic_bundle("Around", 300, 3, true, 0, false, false); // 2.0 + 1.5 + 1.5 = 5.0 >= 4.0
        let (band, score) = classify_band(&familiar_ok, &freq).unwrap();
        assert_eq!(band, WotdBand::Familiar);
        assert!((score - 5.0).abs() < 1e-9);

        // Rank 3000 (Familiar upper edge) vs 3001 (MidTail lower edge)
        let rank_3000 = make_synthetic_bundle("Diseases", 300, 3, true, 0, false, false);
        assert_eq!(
            classify_band(&rank_3000, &freq).unwrap().0,
            WotdBand::Familiar
        );

        let midtail_low = make_synthetic_bundle("Concerning", 120, 1, false, 0, false, false); // 1.7 < 3.0
        assert_eq!(classify_band(&midtail_low, &freq), None);

        let midtail_ok = make_synthetic_bundle("Concerning", 200, 2, false, 0, false, false); // 2.0 + 1.5 = 3.5 >= 3.0
        assert_eq!(
            classify_band(&midtail_ok, &freq).unwrap().0,
            WotdBand::MidTail
        );

        // Rank 45000 (MidTail upper edge) vs 45001 (RareGem lower edge)
        let rank_45000 = make_synthetic_bundle("Prescient", 200, 2, false, 0, false, false);
        assert_eq!(
            classify_band(&rank_45000, &freq).unwrap().0,
            WotdBand::MidTail
        );

        // RareGem needs score >= 5.0 AND (has_quote || (has_etymology && prose >= 200))
        // Case 1: score = 2.0 + 1.5 + 2.0 = 5.5 (syn_note, no quote, no etymology) -> fails extra gate!
        let rare_missing_gate = make_synthetic_bundle("Instilling", 250, 2, false, 0, true, false);
        assert_eq!(classify_band(&rare_missing_gate, &freq), None);

        // Case 2: etymology + prose 180 (< 200), no quote, syn_note -> score 6.7 >= 5.0, but prose < 200 -> None
        let rare_short_etym = make_synthetic_bundle("Apricity", 180, 2, true, 0, true, false);
        assert_eq!(classify_band(&rare_short_etym, &freq), None);

        // Case 3: etymology + prose 200, no quote, score = 2.0 + 1.5 + 1.5 = 5.0 -> RareGem!
        let rare_etym_200 = make_synthetic_bundle("Apricity", 200, 2, true, 0, false, false);
        assert_eq!(
            classify_band(&rare_etym_200, &freq).unwrap().0,
            WotdBand::RareGem
        );

        // Case 4: quote + prose 130, no etymology, score = 1.2 + 0.5 + 3.0 = 4.7 < 5.0 -> None
        let rare_quote_low_score =
            make_synthetic_bundle("Apricity", 130, 1, false, 1, false, false);
        assert_eq!(classify_band(&rare_quote_low_score, &freq), None);

        // Case 5: quote + prose 200, 2 senses, score = 2.0 + 1.5 + 3.0 = 6.5 >= 5.0 -> RareGem!
        let rare_quote_ok = make_synthetic_bundle("Apricity", 200, 2, false, 1, false, false);
        assert_eq!(
            classify_band(&rare_quote_ok, &freq).unwrap().0,
            WotdBand::RareGem
        );
    }

    #[test]
    fn build_wotd_pools_is_deterministic_per_seed_and_shuffles() {
        let freq = FrequencyTable::bundled();
        let entries = vec![
            // 0: excluded top-400
            make_synthetic_bundle("Sale", 300, 3, true, 2, true, true),
            // 1: excluded short
            make_synthetic_bundle("Cat", 300, 3, true, 2, true, true),
            // 2..=7: Familiar (ranks 400..=3000)
            make_synthetic_bundle("Around", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Diseases", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Market", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Point", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Things", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Contained", 300, 3, true, 1, false, false),
            // 8..=14: MidTail (ranks 3001..=45000)
            make_synthetic_bundle("Shadow", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Concerning", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Twilight", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Melancholy", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Solitude", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Tempest", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Vellum", 300, 3, true, 1, false, false),
            // 15..=20: RareGem (rank > 45000 or None)
            make_synthetic_bundle("Apricity", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Vespertine", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Fuliginous", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Brumous", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Susurrus", 300, 3, true, 1, false, false),
            make_synthetic_bundle("Crepuscular", 300, 3, true, 1, false, false),
        ];

        let pools_a = build_wotd_pools(&entries, &freq, DEFAULT_WOTD_SEED);
        let pools_b = build_wotd_pools(&entries, &freq, DEFAULT_WOTD_SEED);
        assert_eq!(pools_a, pools_b);

        let all_pooled: Vec<usize> = pools_a.values().flat_map(|v| v.iter().copied()).collect();
        assert!(!all_pooled.contains(&0));
        assert!(!all_pooled.contains(&1));
        assert_eq!(pools_a[&WotdBand::Familiar].len(), 6);
        assert_eq!(pools_a[&WotdBand::MidTail].len(), 7);
        assert_eq!(pools_a[&WotdBand::RareGem].len(), 6);

        let pools_other = build_wotd_pools(&entries, &freq, DEFAULT_WOTD_SEED ^ 0xFF);
        for band in [WotdBand::Familiar, WotdBand::MidTail, WotdBand::RareGem] {
            let mut sorted_a = pools_a[&band].clone();
            let mut sorted_other = pools_other[&band].clone();
            sorted_a.sort_unstable();
            sorted_other.sort_unstable();
            assert_eq!(sorted_a, sorted_other);
            assert_ne!(
                pools_a[&band], pools_other[&band],
                "different seeds should shuffle {band:?} differently"
            );
        }
    }

    #[test]
    fn cadence_produces_exact_60_20_20_ratio_with_zero_repeats_over_year() {
        let mut sizes = HashMap::new();
        sizes.insert(WotdBand::Familiar, 400);
        sizes.insert(WotdBand::MidTail, 1200);
        sizes.insert(WotdBand::RareGem, 400);

        let start = NaiveDate::from_ymd_opt(2026, 1, 1).unwrap();
        let mut counts: HashMap<WotdBand, usize> = HashMap::new();
        let mut seen = HashSet::new();
        let mut prev_band = None;

        for offset in 0..360 {
            let date = start + chrono::Duration::days(offset);
            let (band, slot) = band_and_slot_for_date(date, &sizes).unwrap();
            if matches!(band, WotdBand::Familiar | WotdBand::RareGem) {
                assert_ne!(
                    prev_band,
                    Some(band),
                    "never two rare or familiar days back-to-back"
                );
            }
            prev_band = Some(band);
            *counts.entry(band).or_default() += 1;
            assert!(seen.insert((band, slot)), "duplicate on day {offset}");
        }

        assert_eq!(counts[&WotdBand::MidTail], 216); // 60%
        assert_eq!(counts[&WotdBand::Familiar], 72); // 20%
        assert_eq!(counts[&WotdBand::RareGem], 72); // 20%
    }

    #[test]
    fn band_and_slot_for_date_handles_pre_epoch_dates_and_fallback() {
        let mut sizes = HashMap::new();
        sizes.insert(WotdBand::Familiar, 400);
        sizes.insert(WotdBand::MidTail, 1200);
        sizes.insert(WotdBand::RareGem, 400);

        let start = NaiveDate::from_ymd_opt(2025, 11, 1).unwrap();
        let mut seen = HashSet::new();
        let mut prev_band = None;
        for offset in 0..120 {
            let date = start + chrono::Duration::days(offset);
            let (band, slot) = band_and_slot_for_date(date, &sizes).unwrap();
            assert!(slot < sizes[&band]);
            if matches!(band, WotdBand::Familiar | WotdBand::RareGem) {
                assert_ne!(prev_band, Some(band));
            }
            prev_band = Some(band);
            assert!(
                seen.insert((band, slot)),
                "duplicate across epoch boundary on offset {offset}"
            );
        }

        let mut only_mid = HashMap::new();
        only_mid.insert(WotdBand::MidTail, 5);
        only_mid.insert(WotdBand::Familiar, 0);
        let d1 = NaiveDate::from_ymd_opt(2026, 1, 3).unwrap();
        let d2 = NaiveDate::from_ymd_opt(2026, 1, 5).unwrap();
        let pick1 = band_and_slot_for_date(d1, &only_mid).unwrap();
        let pick2 = band_and_slot_for_date(d2, &only_mid).unwrap();
        assert_eq!(pick1.0, WotdBand::MidTail);
        assert_eq!(pick2.0, WotdBand::MidTail);
        assert!(pick1.1 < 5 && pick2.1 < 5);
        assert_ne!(pick1.1, pick2.1);

        assert_eq!(band_and_slot_for_date(d1, &HashMap::new()), None);
    }

    #[test]
    fn pick_random_band_and_slot_follows_60_20_20_distribution_and_handles_edge_cases() {
        let mut sizes = HashMap::new();
        sizes.insert(WotdBand::Familiar, 400);
        sizes.insert(WotdBand::MidTail, 1200);
        sizes.insert(WotdBand::RareGem, 400);

        let mut counts: HashMap<WotdBand, usize> = HashMap::new();
        let mut unique_slots = HashSet::new();
        let draws = 10_000_u64;
        for seed in 0..draws {
            let (band, slot) = pick_random_band_and_slot(seed, &sizes).unwrap();
            assert!(slot < sizes[&band]);
            *counts.entry(band).or_default() += 1;
            unique_slots.insert((band, slot));
        }

        let mid = counts[&WotdBand::MidTail];
        let fam = counts[&WotdBand::Familiar];
        let rare = counts[&WotdBand::RareGem];
        assert!(
            (5750..=6250).contains(&mid),
            "mid count {mid} out of expected 60% range"
        );
        assert!(
            (1750..=2250).contains(&fam),
            "familiar count {fam} out of expected 20% range"
        );
        assert!(
            (1750..=2250).contains(&rare),
            "rare count {rare} out of expected 20% range"
        );
        assert!(unique_slots.len() > 1500);

        let mut single = HashMap::new();
        single.insert(WotdBand::RareGem, 3);
        let (b, s) = pick_random_band_and_slot(12345, &single).unwrap();
        assert_eq!(b, WotdBand::RareGem);
        assert!(s < 3);

        let mut zeros = HashMap::new();
        zeros.insert(WotdBand::Familiar, 0);
        zeros.insert(WotdBand::MidTail, 0);
        zeros.insert(WotdBand::RareGem, 0);
        assert_eq!(pick_random_band_and_slot(42, &zeros), None);
        assert_eq!(pick_random_band_and_slot(42, &HashMap::new()), None);
    }
}
