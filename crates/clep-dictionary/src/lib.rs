pub mod error;
pub mod parser;
pub mod stardict;

pub use error::DictionaryError;
pub use parser::{ParsedEntryBundle, ParsedHomograph, ParsedQuote, ParsedSense, ParsedSubSense};
