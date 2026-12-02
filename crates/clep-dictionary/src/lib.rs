pub mod error;
pub mod parser;
pub mod stardict;
pub mod wotd;

pub use error::DictionaryError;
pub use parser::{ParsedEntryBundle, ParsedHomograph, ParsedQuote, ParsedSense, ParsedSubSense};
pub use wotd::{DEFAULT_WOTD_SEED, FrequencyTable, WotdBand, WotdCandidate};
