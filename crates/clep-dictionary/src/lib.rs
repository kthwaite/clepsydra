pub mod error;
pub mod parser;
pub mod stardict;
pub mod store;
pub mod wotd;

pub use error::DictionaryError;
pub use parser::{ParsedEntryBundle, ParsedHomograph, ParsedQuote, ParsedSense, ParsedSubSense};
pub use store::{
    BrowseResult, DictionaryEntry, DictionaryEntrySummary, DictionaryStore, LetterCount,
    LookupResult, MatchKind, OpenStoreOutcome, RandomWordResult, SCHEMA_VERSION, SearchMode,
    SearchResult, StoreMetadata, WotdResult, build_store_atomic,
};
pub use wotd::{DEFAULT_WOTD_SEED, FrequencyTable, WotdBand, WotdCandidate};
