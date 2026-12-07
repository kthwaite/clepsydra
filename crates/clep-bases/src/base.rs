//! Base definitions: TOML files under `bases/` declaring a membership filter,
//! a property schema, and saved views over pages.
//!
//! Bases are views over pages; they never own pages. A page may match many
//! bases; deleting a base deletes nothing else. Parse failures never poison
//! the registry — a broken base is listed with its diagnostics and excluded
//! from evaluation.

use std::{
    borrow::Cow,
    collections::{BTreeMap, HashMap, HashSet},
    path::Path,
};

use serde::{Deserialize, Serialize};

use crate::query::{QueryContext, ResolvedField, resolve_field};
use clep_vault::Vault;
use utoipa::ToSchema;

/// System fields addressable in filters/sorts/columns without declaration.
/// Bare references resolve system-first; a declared property with the same
/// name remains addressable through `prop.<name>`.
pub const SYSTEM_FIELDS: &[&str] = &[
    "id",
    "path",
    "title",
    "kind",
    "project",
    "tags",
    "aliases",
    "created_at",
    "updated_at",
    "encryption",
    "journal_date",
    "word_count",
];

/// View-only system column projected from the indexed Markdown body.
pub const BODY_COLUMN: &str = "body";

pub(crate) fn is_body_field_reference(field: &str) -> bool {
    field == BODY_COLUMN
        || field.strip_prefix("sys.") == Some(BODY_COLUMN)
        || field.strip_prefix("prop.") == Some(BODY_COLUMN)
}

/// Closed set of declarable property types (v1).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum PropertyType {
    Text,
    Number,
    Rating,
    Bool,
    Date,
    Datetime,
    Select,
    Status,
    MultiSelect,
    Url,
    Relation,
}

impl PropertyType {
    /// Whether an ordering comparison (`lt`/`gt`/…) makes sense for values of
    /// this type. `select` options are categories, not an ordered domain.
    pub fn is_ordered(self) -> bool {
        matches!(
            self,
            PropertyType::Number
                | PropertyType::Rating
                | PropertyType::Date
                | PropertyType::Datetime
        )
    }

    /// Whether `contains` is defined for the type. Text-like values use
    /// literal substring matching; categorical values use exact membership.
    pub fn supports_contains(self) -> bool {
        !matches!(
            self,
            PropertyType::Number | PropertyType::Rating | PropertyType::Bool
        )
    }

    /// Whether `links_to` can be evaluated through the links index.
    pub fn supports_links_to(self) -> bool {
        self == PropertyType::Relation
    }

    /// Whether saved-view evaluation can order this property as one scalar
    /// value per page.
    pub fn is_scalar_sortable(self) -> bool {
        !matches!(self, PropertyType::MultiSelect | PropertyType::Relation)
    }

    /// Whether a relative-date predicate (`is_today`, …) is defined for the type.
    pub fn supports_relative_date(self) -> bool {
        matches!(self, PropertyType::Date | PropertyType::Datetime)
    }

    /// Whether `starts_with` / `ends_with` are defined: substring types only.
    /// Categorical and multi-valued types treat `contains` as membership, so
    /// affix matching has no meaning for them.
    pub fn supports_affix(self) -> bool {
        matches!(self, PropertyType::Text | PropertyType::Url)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum StatusGroup {
    Todo,
    InProgress,
    Complete,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(untagged)]
pub enum PropertyOption {
    Plain(String),
    Grouped { value: String, group: StatusGroup },
}

impl PropertyOption {
    pub fn value(&self) -> &str {
        match self {
            Self::Plain(value) | Self::Grouped { value, .. } => value,
        }
    }

    fn group(&self) -> Option<StatusGroup> {
        match self {
            Self::Plain(_) => None,
            Self::Grouped { group, .. } => Some(*group),
        }
    }
}

impl From<&str> for PropertyOption {
    fn from(value: &str) -> Self {
        Self::Plain(value.into())
    }
}

/// A declared property in a base's schema.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct PropertyDefinition {
    #[serde(rename = "type")]
    pub property_type: PropertyType,
    /// An empty selection vocabulary is open. Only status options may carry
    /// a lifecycle group; a plain status string belongs to no group.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<PropertyOption>,
    /// Inclusive upper bound for a rating, default 5. Valid only for ratings.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[schema(minimum = 1, maximum = 10)]
    pub max: Option<u8>,
    /// Advisory single-value constraint for `relation` (diagnostic, never
    /// enforcement).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub many: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<NumberFormat>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub currency: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display: Option<NumberDisplay>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<f64>,
}

impl PropertyDefinition {
    pub fn rating_max(&self) -> u8 {
        self.max.unwrap_or(5)
    }

    pub fn option_labels(&self) -> String {
        self.options
            .iter()
            .map(PropertyOption::value)
            .collect::<Vec<_>>()
            .join(", ")
    }

    pub(crate) fn group_values(&self, group: StatusGroup) -> impl Iterator<Item = &str> {
        self.options
            .iter()
            .filter(move |option| option.group() == Some(group))
            .map(PropertyOption::value)
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NumberFormat {
    Plain,
    Integer,
    Decimal,
    Percent,
    Currency,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum NumberDisplay {
    Number,
    Bar,
    Ring,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct RowTemplate {
    pub name: String,
    #[serde(default)]
    pub fields: std::collections::BTreeMap<String, serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body: Option<String>,
}

/// Property defaults available to every Base without persisting declarations.
/// Explicit declarations always take precedence.
static BUILTIN_PROPERTIES: &[(&str, PropertyDefinition)] = &[
    (
        clep_vault::meeting::OCCURRED_AT_KEY,
        PropertyDefinition {
            property_type: PropertyType::Datetime,
            options: Vec::new(),
            max: None,
            many: None,
            description: None,
            default: None,
            format: None,
            currency: None,
            display: None,
            target: None,
        },
    ),
    (
        clep_vault::attendance::ATTENDEES_KEY,
        PropertyDefinition {
            property_type: PropertyType::Relation,
            options: Vec::new(),
            max: None,
            many: Some(true),
            description: None,
            default: None,
            format: None,
            currency: None,
            display: None,
            target: None,
        },
    ),
];

pub fn builtin_property(key: &str) -> Option<&'static PropertyDefinition> {
    BUILTIN_PROPERTIES
        .iter()
        .find(|(name, _)| *name == key)
        .map(|(_, definition)| definition)
}

/// Comparison operators for filter predicates.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum Op {
    Eq,
    Ne,
    Lt,
    Lte,
    Gt,
    Gte,
    /// Substring on text; membership on multi-valued.
    Contains,
    /// Negation of `contains`; a missing property matches, like `ne`.
    NotContains,
    /// Prefix match on substring-typed values (ASCII case-insensitive).
    StartsWith,
    /// Suffix match on substring-typed values (ASCII case-insensitive).
    EndsWith,
    /// Value is an array of candidates.
    In,
    /// Relation → links table, canonical-name (or UUID) match.
    LinksTo,
    IsEmpty,
    NotEmpty,
    IsTodo,
    IsInProgress,
    IsComplete,
    /// Value-less relative-date predicates anchored on the evaluation date.
    IsToday,
    IsThisWeek,
    IsPastWeek,
    IsNextWeek,
    IsThisMonth,
}

impl Op {
    pub fn is_ordering(self) -> bool {
        matches!(self, Op::Lt | Op::Lte | Op::Gt | Op::Gte)
    }

    pub fn is_relative_date(self) -> bool {
        matches!(
            self,
            Op::IsToday | Op::IsThisWeek | Op::IsPastWeek | Op::IsNextWeek | Op::IsThisMonth
        )
    }

    pub fn status_group(self) -> Option<StatusGroup> {
        match self {
            Self::IsTodo => Some(StatusGroup::Todo),
            Self::IsInProgress => Some(StatusGroup::InProgress),
            Self::IsComplete => Some(StatusGroup::Complete),
            _ => None,
        }
    }

    /// Operators that take no `value`.
    pub fn is_valueless(self) -> bool {
        matches!(self, Op::IsEmpty | Op::NotEmpty)
            || self.is_relative_date()
            || self.status_group().is_some()
    }

    /// `starts_with` / `ends_with`: substring-shaped, never membership.
    pub fn is_affix(self) -> bool {
        matches!(self, Op::StartsWith | Op::EndsWith)
    }

    /// The wire name (snake_case), for diagnostics.
    pub fn as_str(self) -> &'static str {
        match self {
            Op::Eq => "eq",
            Op::Ne => "ne",
            Op::Lt => "lt",
            Op::Lte => "lte",
            Op::Gt => "gt",
            Op::Gte => "gte",
            Op::Contains => "contains",
            Op::NotContains => "not_contains",
            Op::StartsWith => "starts_with",
            Op::EndsWith => "ends_with",
            Op::In => "in",
            Op::LinksTo => "links_to",
            Op::IsEmpty => "is_empty",
            Op::NotEmpty => "not_empty",
            Op::IsTodo => "is_todo",
            Op::IsInProgress => "is_in_progress",
            Op::IsComplete => "is_complete",
            Op::IsToday => "is_today",
            Op::IsThisWeek => "is_this_week",
            Op::IsPastWeek => "is_past_week",
            Op::IsNextWeek => "is_next_week",
            Op::IsThisMonth => "is_this_month",
        }
    }
}

/// Half-open `[start, end)` date window for a relative-date operator.
/// Weeks start on Monday; `is_past_week` and `is_next_week` are rolling
/// seven-day windows anchored on `today`.
pub fn relative_date_window(
    op: Op,
    today: chrono::NaiveDate,
) -> Option<(chrono::NaiveDate, chrono::NaiveDate)> {
    use chrono::{Datelike, Duration, NaiveDate};
    let days = |n: i64| Duration::days(n);
    Some(match op {
        Op::IsToday => (today, today + days(1)),
        Op::IsThisWeek => {
            let monday = today - days(i64::from(today.weekday().num_days_from_monday()));
            (monday, monday + days(7))
        }
        Op::IsPastWeek => (today - days(7), today + days(1)),
        Op::IsNextWeek => (today + days(1), today + days(8)),
        Op::IsThisMonth => {
            let first = NaiveDate::from_ymd_opt(today.year(), today.month(), 1)?;
            let next = if today.month() == 12 {
                NaiveDate::from_ymd_opt(today.year() + 1, 1, 1)?
            } else {
                NaiveDate::from_ymd_opt(today.year(), today.month() + 1, 1)?
            };
            (first, next)
        }
        _ => return None,
    })
}

/// The `YYYY-MM-DD` face of an ISO date or date-time string, as written
/// (no time-zone conversion).
pub fn date_face(text: &str) -> Option<chrono::NaiveDate> {
    let head = text.get(..10)?;
    chrono::NaiveDate::parse_from_str(head, "%Y-%m-%d").ok()
}

/// The filter AST. Deserializes identically from base files (TOML — inline
/// tables or array-of-tables) and the generic query endpoint (JSON).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Filter {
    All(Vec<Filter>),
    Any(Vec<Filter>),
    Not(Box<Filter>),
    #[serde(untagged)]
    Cmp {
        field: String,
        op: Op,
        #[serde(
            default,
            skip_serializing_if = "serde_json::Value::is_null",
            deserialize_with = "deserialize_operand"
        )]
        value: serde_json::Value,
    },
}

/// The key `toml` uses to pass a native date-time through serde.
const TOML_DATETIME_MARKER: &str = "$__toml_private_datetime";

/// Deserialize a filter operand. A base file may spell a date operand as a
/// native TOML date (`value = 2026-08-09`), which reaches a JSON value as
/// `toml`'s private marker object; read it as the ISO string it spells, like
/// every other TOML date (`toml_value_to_json`).
fn deserialize_operand<'de, D: serde::Deserializer<'de>>(
    deserializer: D,
) -> Result<serde_json::Value, D::Error> {
    serde_json::Value::deserialize(deserializer).map(toml_dates_as_strings)
}

fn toml_dates_as_strings(value: serde_json::Value) -> serde_json::Value {
    match value {
        serde_json::Value::Object(mut fields) => {
            if fields.len() == 1
                && let Some(serde_json::Value::String(date)) = fields.get_mut(TOML_DATETIME_MARKER)
            {
                return serde_json::Value::String(std::mem::take(date));
            }
            serde_json::Value::Object(fields)
        }
        serde_json::Value::Array(items) => {
            serde_json::Value::Array(items.into_iter().map(toml_dates_as_strings).collect())
        }
        other => other,
    }
}

// The AST is recursive; utoipa's derived schema generation recurses without
// terminating on it, so the OpenAPI surface describes it as an opaque object.
impl utoipa::PartialSchema for Filter {
    fn schema() -> utoipa::openapi::RefOr<utoipa::openapi::schema::Schema> {
        utoipa::openapi::ObjectBuilder::new()
            .description(Some(
                "Recursive filter AST: {\"all\": [Filter]}, {\"any\": [Filter]}, \
                 {\"not\": Filter}, or {\"field\", \"op\", \"value\"}",
            ))
            .into()
    }
}

impl ToSchema for Filter {}

/// One sort key in a view.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct SortKey {
    pub field: String,
    #[serde(default)]
    pub dir: SortDir,
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum SortDir {
    #[default]
    Asc,
    Desc,
}

/// An aggregate over a group (or the whole result set).
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct Aggregate {
    #[serde(rename = "fn")]
    pub function: AggregateFn,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum AggregateFn {
    Count,
    Sum,
    Avg,
    Min,
    Max,
    /// Rows where the field is absent.
    CountEmpty,
    /// Rows where the field is present.
    CountFilled,
    /// `100 * count_filled / count`, rounded to one decimal.
    PercentFilled,
    /// Distinct present values (first array element only).
    CountUnique,
    /// Middle value of the present values (mean of the two middles for numbers).
    Median,
    /// `max - min`; days for dates.
    Range,
}

impl AggregateFn {
    /// Every function but `count` folds a field.
    pub fn requires_field(self) -> bool {
        !matches!(self, AggregateFn::Count)
    }

    /// Numeric/temporal folds: need `number`, `date`, `datetime`, or `word_count`.
    pub fn is_fold(self) -> bool {
        matches!(
            self,
            AggregateFn::Sum
                | AggregateFn::Avg
                | AggregateFn::Min
                | AggregateFn::Max
                | AggregateFn::Median
                | AggregateFn::Range
        )
    }

    pub fn as_str(self) -> &'static str {
        match self {
            AggregateFn::Count => "count",
            AggregateFn::Sum => "sum",
            AggregateFn::Avg => "avg",
            AggregateFn::Min => "min",
            AggregateFn::Max => "max",
            AggregateFn::CountEmpty => "count_empty",
            AggregateFn::CountFilled => "count_filled",
            AggregateFn::PercentFilled => "percent_filled",
            AggregateFn::CountUnique => "count_unique",
            AggregateFn::Median => "median",
            AggregateFn::Range => "range",
        }
    }
}

/// One field shown in a Base's default preview, in configured order.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize, ToSchema)]
pub struct PreviewFieldDefinition {
    pub field: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// A theme-owned row accent, never arbitrary CSS.
#[derive(Debug, Clone, Copy, Serialize, Deserialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum RowColor {
    Sepia,
    Verdigris,
    Slate,
    Madder,
    Ochre,
    Indigo,
}

#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ColorRule {
    pub filter: Filter,
    pub color: RowColor,
}

/// A whole-view aggregate, optionally presented against a numeric target.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct MetricDefinition {
    #[serde(rename = "fn")]
    pub function: AggregateFn,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub target: Option<f64>,
}

/// Keep unrecognized layout names intact when a vault syncs from a newer client.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ViewLayout {
    #[default]
    Table,
    Board,
    #[serde(untagged)]
    Unknown(String),
}

/// A saved view: layout, optional extra filter, sort, grouping, columns.
#[derive(Debug, Clone, Serialize, Deserialize, ToSchema)]
pub struct ViewDefinition {
    pub name: String,
    /// Per-field display labels. A sorted map makes wire serialization stable.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub labels: BTreeMap<String, String>,
    /// `table` (default), `board`, or a layout supplied by a newer client.
    #[serde(default)]
    #[schema(value_type = String)]
    pub layout: ViewLayout,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<Filter>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub sort: Vec<SortKey>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub group_by: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub aggregates: Vec<Aggregate>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub color_rules: Vec<ColorRule>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub metrics: Vec<MetricDefinition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub columns: Vec<String>,
}

/// The parsed model of a `.base.toml` file.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaseFile {
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    /// Hide declared properties by default on member pages, without changing their values.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub hide_member_properties: bool,
    /// Optional `{field}` template that proposes a title for a new member.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub title_template: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filter: Option<Filter>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub preview: Vec<PreviewFieldDefinition>,
    /// Declared properties in file order (serialized as a key → definition map).
    #[serde(default, with = "property_map")]
    pub properties: Vec<(String, PropertyDefinition)>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub views: Vec<ViewDefinition>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub templates: Vec<RowTemplate>,
}

/// Loose first-stage model: properties stay raw TOML so a single bad
/// declaration (e.g. an unknown type token) becomes a per-property
/// diagnostic instead of failing the whole file.
#[derive(Debug, Deserialize)]
struct RawBaseFile {
    name: String,
    #[serde(default)]
    description: Option<String>,
    #[serde(default)]
    hide_member_properties: bool,
    #[serde(default)]
    title_template: Option<String>,
    #[serde(default)]
    filter: Option<Filter>,
    #[serde(default)]
    preview: Vec<PreviewFieldDefinition>,
    #[serde(default)]
    properties: toml::Table,
    #[serde(default)]
    views: Vec<ViewDefinition>,
    #[serde(default)]
    templates: Vec<RowTemplate>,
}

/// Serialize and deserialize declared properties as a map, keeping input order.
mod property_map {
    use std::fmt;

    use super::PropertyDefinition;
    use serde::de::{Deserializer, MapAccess, Visitor};
    use serde::ser::{SerializeMap, Serializer};

    pub fn serialize<S: Serializer>(
        props: &[(String, PropertyDefinition)],
        serializer: S,
    ) -> Result<S::Ok, S::Error> {
        let mut map = serializer.serialize_map(Some(props.len()))?;
        for (k, v) in props {
            map.serialize_entry(k, v)?;
        }
        map.end()
    }

    pub fn deserialize<'de, D: Deserializer<'de>>(
        deserializer: D,
    ) -> Result<Vec<(String, PropertyDefinition)>, D::Error> {
        struct PropertyMapVisitor;

        impl<'de> Visitor<'de> for PropertyMapVisitor {
            type Value = Vec<(String, PropertyDefinition)>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("a map of property names to property definitions")
            }

            fn visit_map<A: MapAccess<'de>>(self, mut map: A) -> Result<Self::Value, A::Error> {
                let mut properties = Vec::with_capacity(map.size_hint().unwrap_or(0));
                while let Some(entry) = map.next_entry()? {
                    properties.push(entry);
                }
                Ok(properties)
            }
        }

        deserializer.deserialize_map(PropertyMapVisitor)
    }
}

/// A parsed, validated base.
#[derive(Debug, Clone, Serialize)]
pub struct BaseDefinition {
    /// Filename stem; the API identity.
    pub slug: String,
    #[serde(flatten)]
    pub file: BaseFile,
}

impl BaseDefinition {
    pub(crate) fn declared_property(&self, key: &str) -> Option<&PropertyDefinition> {
        self.file
            .properties
            .iter()
            .find(|(k, _)| k == key)
            .map(|(_, def)| def)
    }

    pub fn property(&self, key: &str) -> Option<&PropertyDefinition> {
        self.declared_property(key)
            .or_else(|| builtin_property(key))
    }

    /// Declared properties in file order followed by unoverridden built-ins.
    /// This borrows the schema; it does not add declarations to the Base file.
    pub fn effective_properties(&self) -> impl Iterator<Item = (&str, &PropertyDefinition)> {
        self.file
            .properties
            .iter()
            .map(|(key, definition)| (key.as_str(), definition))
            .chain(
                BUILTIN_PROPERTIES
                    .iter()
                    .filter(|(key, _)| self.declared_property(key).is_none())
                    .map(|(key, definition)| (*key, definition)),
            )
    }

    /// Resolve a saved view using the API's ASCII case-insensitive naming
    /// contract.
    pub fn view(&self, name: &str) -> Option<&ViewDefinition> {
        self.file
            .views
            .iter()
            .find(|view| view.name.eq_ignore_ascii_case(name))
    }
}

/// Severity assigned to a base diagnostic.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, ToSchema)]
#[serde(rename_all = "snake_case")]
pub enum BaseDiagnosticSeverity {
    Error,
    Warning,
}

/// A validation diagnostic for a base file. Never fatal to the registry.
#[derive(Debug, Clone, Serialize, ToSchema)]
pub struct BaseDiagnostic {
    /// Slug of the base (filename stem), even when parsing failed.
    pub slug: String,
    pub severity: BaseDiagnosticSeverity,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub path: Option<String>,
    pub message: String,
}

pub struct ValidationResult {
    pub definition: BaseDefinition,
    pub diagnostics: Vec<BaseDiagnostic>,
}

pub fn validate_definition(slug: &str, file: BaseFile) -> ValidationResult {
    let definition = BaseDefinition {
        slug: slug.to_owned(),
        file,
    };
    let mut diagnostics = Vec::new();
    validate(&definition, &mut diagnostics);
    ValidationResult {
        definition,
        diagnostics,
    }
}

// ---------------------------------------------------------------------------
// In-memory filter matching (LSP path: cheap, no SQL)
// ---------------------------------------------------------------------------

/// Public for the workspace split; not part of the stable API.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct CandidateLinkTarget {
    target_canonical: String,
    target_id: Option<String>,
}

/// Public for the workspace split; not part of the stable API.
pub type CandidateLinkTargets = HashMap<String, Vec<CandidateLinkTarget>>;

/// Public for the workspace split; not part of the stable API.
pub fn candidate_link_targets<E>(
    base: &BaseDefinition,
    meta: &clep_vault::page::PageMeta,
    mut resolve_target_id: impl FnMut(&str) -> Result<Option<String>, E>,
) -> Result<CandidateLinkTargets, E> {
    let mut targets = CandidateLinkTargets::new();
    for (field, definition) in base.effective_properties() {
        if !definition.property_type.supports_links_to() {
            continue;
        }
        let Some(value) = meta.extra.get(field) else {
            continue;
        };
        let values = match value {
            toml::Value::String(value) => vec![value.clone()],
            toml::Value::Array(values) => values
                .iter()
                .filter_map(toml::Value::as_str)
                .map(str::to_owned)
                .collect(),
            _ => Vec::new(),
        };
        let links = clep_vault::link::extract_property_refs(field, &values)
            .into_iter()
            .map(|link| {
                let target_canonical = clep_vault::canonical::CanonicalName::new(&link.target_raw)
                    .as_str()
                    .to_owned();
                let target_id = resolve_target_id(&target_canonical)?;
                Ok(CandidateLinkTarget {
                    target_canonical,
                    target_id,
                })
            })
            .collect::<Result<Vec<_>, E>>()?;
        targets.insert(field.to_owned(), links);
    }
    Ok(targets)
}

pub(crate) struct MetaFilterContext<'a> {
    pub base: &'a BaseDefinition,
    pub meta: &'a clep_vault::page::PageMeta,
    pub path: &'a str,
    pub word_count: Option<u32>,
    pub journal_date: Option<chrono::NaiveDate>,
    pub link_targets: Option<&'a CandidateLinkTargets>,
    /// Evaluation date the relative-date operators anchor on.
    pub today: chrono::NaiveDate,
}

/// Evaluate a base's membership filter against a parsed page's metadata —
/// the completion/diagnostics path, where hitting SQLite per keystroke is
/// not warranted. Semantics mirror the SQL compilation for the common ops;
/// anything unresolvable is conservatively `false`.
/// `word_count` and `journal_date` are never resolved on this path, so any
/// predicate on them (including `journal_date is_today`) is `false` here.
///
/// Relative-date operators anchor on the wall clock; callers that own an
/// evaluation date (an API request's clock) call [`base_matches_meta_on`].
pub fn base_matches_meta(
    base: &BaseDefinition,
    meta: &clep_vault::page::PageMeta,
    path: &str,
) -> bool {
    base_matches_meta_on(base, meta, path, chrono::Utc::now().date_naive())
}

/// [`base_matches_meta`] with an explicit evaluation date.
pub fn base_matches_meta_on(
    base: &BaseDefinition,
    meta: &clep_vault::page::PageMeta,
    path: &str,
    today: chrono::NaiveDate,
) -> bool {
    let context = MetaFilterContext {
        base,
        meta,
        path,
        word_count: None,
        journal_date: None,
        link_targets: None,
        today,
    };
    match &base.file.filter {
        Some(filter) => filter_matches_meta(filter, &context),
        None => true,
    }
}

pub(crate) fn filter_matches_meta(filter: &Filter, context: &MetaFilterContext<'_>) -> bool {
    match filter {
        Filter::All(children) => children
            .iter()
            .all(|child| filter_matches_meta(child, context)),
        Filter::Any(children) => children
            .iter()
            .any(|child| filter_matches_meta(child, context)),
        Filter::Not(child) => !filter_matches_meta(child, context),
        Filter::Cmp { field, op, value } => cmp_matches_meta(field, *op, value, context),
    }
}

pub(crate) fn fixed_candidate_comparison_matches(
    base: &BaseDefinition,
    field: &str,
    op: Op,
    value: &serde_json::Value,
    today: chrono::NaiveDate,
) -> Option<bool> {
    use crate::query::{QueryContext, ResolvedField, SysField, resolve_field};

    let context = QueryContext::for_base(base);
    let resolved = resolve_field(field, &context).ok()?;
    if let Some(group) = op.status_group() {
        let possible = matches!(&resolved, ResolvedField::Prop { key, ty: PropertyType::Status }
            if base.property(key).is_some_and(|definition| definition.group_values(group).next().is_some()));
        return (!possible).then_some(false);
    }
    if op == Op::LinksTo
        && (!matches!(
            &resolved,
            ResolvedField::Prop { ty, .. } if ty.supports_links_to()
        ) || !value.is_string())
    {
        return Some(false);
    }
    match resolved {
        ResolvedField::Sys(SysField::WordCount) => Some(scalar_matches(
            Some(Comparable::Number(0.0)),
            PropertyType::Number,
            op,
            value,
            false,
            today,
        )),
        ResolvedField::Sys(SysField::JournalDate) => Some(scalar_matches(
            None,
            PropertyType::Date,
            op,
            value,
            false,
            today,
        )),
        // A blank member is written now, so its timestamps are fixed to the
        // evaluation date: relative-date predicates on them decide outright.
        ResolvedField::Sys(sys @ (SysField::CreatedAt | SysField::UpdatedAt))
            if op.is_relative_date() =>
        {
            Some(scalar_matches(
                Some(Comparable::Text(Cow::Owned(today.to_string()))),
                system_match_type(sys, op),
                op,
                value,
                false,
                today,
            ))
        }
        ResolvedField::Prop { ty, .. }
            if matches!(op, Op::Contains | Op::NotContains) && !ty.supports_contains() =>
        {
            Some(false)
        }
        ResolvedField::Prop { ty, .. } if op.is_relative_date() && !ty.supports_relative_date() => {
            Some(false)
        }
        ResolvedField::Prop { ty, .. } if op.is_affix() && !ty.supports_affix() => Some(false),
        ResolvedField::Prop { key, ty } if base.property(&key).is_none() => {
            Some(property_matches(None, ty, op, value, None, today))
        }
        _ => None,
    }
}

fn cmp_matches_meta(
    field: &str,
    op: Op,
    value: &serde_json::Value,
    context: &MetaFilterContext<'_>,
) -> bool {
    use crate::query::{QueryContext, ResolvedField, SysField, resolve_field};

    let query_context = QueryContext::for_base(context.base);
    let Ok(resolved) = resolve_field(field, &query_context) else {
        return false;
    };
    if let Some(group) = op.status_group() {
        let ResolvedField::Prop {
            key,
            ty: PropertyType::Status,
        } = resolved
        else {
            return false;
        };
        let Some(definition) = context.base.property(&key) else {
            return false;
        };
        let matches = |item: &toml::Value| {
            let Some(Comparable::Text(label)) = current_scalar(item, PropertyType::Status) else {
                return false;
            };
            definition.group_values(group).any(|value| value == label)
        };
        return match context.meta.extra.get(&key) {
            Some(toml::Value::Array(items)) => items.iter().any(matches),
            Some(item) => matches(item),
            None => false,
        };
    }
    match resolved {
        ResolvedField::Sys(SysField::Tags) => {
            let kind = clep_vault::kind::resolve(context.path, context.meta.kind).0;
            let effective = clep_vault::kind::effective_tags(kind, &context.meta.tags);
            membership_matches(&effective, op, value, false)
        }
        ResolvedField::Sys(SysField::Aliases) => {
            membership_matches(&context.meta.aliases, op, value, true)
        }
        ResolvedField::Sys(sys) => scalar_matches(
            system_scalar(sys, context),
            system_match_type(sys, op),
            op,
            value,
            false,
            context.today,
        ),
        ResolvedField::Prop { key, ty } => property_matches(
            context.meta.extra.get(&key),
            ty,
            op,
            value,
            context
                .link_targets
                .and_then(|targets| targets.get(&key).map(Vec::as_slice)),
            context.today,
        ),
    }
}

/// The property type a system field compares as under `op`. `created_at` and
/// `updated_at` are text everywhere else, but they hold ISO timestamps, so
/// relative-date predicates read them as datetimes — mirroring
/// `SysField::supports_relative_date` so SQL and in-memory stay in parity.
fn system_match_type(sys: crate::query::SysField, op: Op) -> PropertyType {
    use crate::query::SysField;

    if op.is_relative_date() && sys.supports_relative_date() {
        return match sys {
            SysField::JournalDate => PropertyType::Date,
            _ => PropertyType::Datetime,
        };
    }
    sys.property_type()
}

fn system_scalar<'a>(
    sys: crate::query::SysField,
    context: &'a MetaFilterContext<'_>,
) -> Option<Comparable<'a>> {
    use crate::query::SysField;

    match sys {
        SysField::Id => Some(Comparable::Text(Cow::Owned(context.meta.id.to_string()))),
        SysField::Path => Some(Comparable::Text(Cow::Borrowed(context.path))),
        SysField::Title => context
            .meta
            .title
            .as_deref()
            .map(|value| Comparable::Text(Cow::Borrowed(value))),
        SysField::Kind => Some(Comparable::Text(Cow::Owned(
            clep_vault::kind::resolve(context.path, context.meta.kind)
                .0
                .as_str()
                .to_string(),
        ))),
        SysField::Project => context
            .meta
            .project
            .as_deref()
            .map(|value| Comparable::Text(Cow::Borrowed(value))),
        SysField::CreatedAt => context
            .meta
            .created_at
            .map(|value| Comparable::Text(Cow::Owned(value.to_rfc3339()))),
        SysField::UpdatedAt => context
            .meta
            .updated_at
            .map(|value| Comparable::Text(Cow::Owned(value.to_rfc3339()))),
        SysField::Encryption => Some(Comparable::Bool(context.meta.encryption.is_some())),
        SysField::JournalDate => context
            .journal_date
            .map(|value| Comparable::Text(Cow::Owned(value.to_string()))),
        SysField::WordCount => context
            .word_count
            .map(|value| Comparable::Number(f64::from(value))),
        SysField::Tags | SysField::Aliases => None,
    }
}

fn membership_matches(
    current: &[String],
    op: Op,
    value: &serde_json::Value,
    canonicalize: bool,
) -> bool {
    let contains = |expected: &str| membership_contains(current, expected, canonicalize);
    match op {
        Op::Eq | Op::Contains => value.as_str().is_some_and(contains),
        Op::Ne | Op::NotContains => value.as_str().is_some_and(|expected| !contains(expected)),
        Op::In => value.as_array().is_some_and(|values| {
            values.iter().all(serde_json::Value::is_string)
                && values
                    .iter()
                    .filter_map(serde_json::Value::as_str)
                    .any(contains)
        }),
        Op::IsEmpty => current.is_empty(),
        Op::NotEmpty => !current.is_empty(),
        _ => false,
    }
}

fn membership_contains(current: &[String], expected: &str, canonicalize: bool) -> bool {
    if !canonicalize {
        return current.iter().any(|item| item == expected);
    }
    let expected = clep_vault::canonical::CanonicalName::from_title(expected);
    current.iter().any(|item| {
        clep_vault::canonical::CanonicalName::from_title(item).as_str() == expected.as_str()
    })
}

#[derive(Debug)]
enum Comparable<'a> {
    Text(Cow<'a, str>),
    Number(f64),
    Bool(bool),
}

fn property_matches(
    current: Option<&toml::Value>,
    property_type: PropertyType,
    op: Op,
    value: &serde_json::Value,
    link_targets: Option<&[CandidateLinkTarget]>,
    today: chrono::NaiveDate,
) -> bool {
    let present = current.is_some_and(|current| !toml_value_is_empty(current));
    match op {
        Op::IsEmpty => return !present,
        Op::NotEmpty => return present,
        _ => {}
    }
    if op == Op::LinksTo {
        if !property_type.supports_links_to() {
            return false;
        }
        let Some(expected) = value.as_str() else {
            return false;
        };
        let expected = clep_vault::link::normalize_links_to_target(expected);
        return link_targets.is_some_and(|targets| {
            targets.iter().any(|target| {
                target.target_id.as_deref() == Some(expected.target_id.as_str())
                    || target.target_canonical == expected.target_canonical
            })
        });
    }
    // A `contains`-family op on a type that has no `contains` is invalid in SQL
    // (`InvalidOp`); mirror that as a non-match before the absent-value rule.
    if matches!(op, Op::Contains | Op::NotContains) && !property_type.supports_contains() {
        return false;
    }
    let Some(current) = current.filter(|current| !toml_value_is_empty(current)) else {
        return matches!(op, Op::Ne | Op::NotContains)
            && expected_scalar(property_type, value).is_some();
    };
    if let toml::Value::Array(items) = current {
        // Negations hold only when *no* element matches the positive form.
        return match op {
            Op::Ne | Op::NotContains => {
                let positive = if op == Op::Ne { Op::Eq } else { Op::Contains };
                items
                    .iter()
                    .filter(|item| !toml_value_is_empty(item))
                    .all(|item| {
                        !property_scalar_matches(item, property_type, positive, value, today)
                    })
            }
            _ => items
                .iter()
                .filter(|item| !toml_value_is_empty(item))
                .any(|item| property_scalar_matches(item, property_type, op, value, today)),
        };
    }
    property_scalar_matches(current, property_type, op, value, today)
}

fn property_scalar_matches(
    current: &toml::Value,
    property_type: PropertyType,
    op: Op,
    value: &serde_json::Value,
    today: chrono::NaiveDate,
) -> bool {
    if op == Op::LinksTo {
        return false;
    }
    scalar_matches(
        current_scalar(current, property_type),
        property_type,
        op,
        value,
        matches!(
            property_type,
            PropertyType::Select
                | PropertyType::Status
                | PropertyType::MultiSelect
                | PropertyType::Relation
        ),
        today,
    )
}

/// Emptiness as the index projects it (`clep-index`'s property deriver): an
/// empty string and an empty array have no row, and neither has an array
/// whose elements are all empty strings or empty arrays.
fn toml_value_is_empty(value: &toml::Value) -> bool {
    match value {
        toml::Value::String(value) => value.is_empty(),
        toml::Value::Array(values) => values.iter().all(toml_scalar_is_empty),
        _ => false,
    }
}

fn toml_scalar_is_empty(value: &toml::Value) -> bool {
    match value {
        toml::Value::String(value) => value.is_empty(),
        toml::Value::Array(values) => values.is_empty(),
        _ => false,
    }
}

fn current_scalar(current: &toml::Value, property_type: PropertyType) -> Option<Comparable<'_>> {
    match property_type {
        PropertyType::Number | PropertyType::Rating => match current {
            toml::Value::Integer(value) => Some(Comparable::Number(*value as f64)),
            toml::Value::Float(value) => Some(Comparable::Number(*value)),
            _ => None,
        },
        PropertyType::Bool => current.as_bool().map(Comparable::Bool),
        // The index gives a date face only to a value that has a date: a
        // bare local time is not one.
        PropertyType::Date | PropertyType::Datetime => match current {
            toml::Value::Datetime(value) if value.date.is_some() => {
                Some(Comparable::Text(Cow::Owned(value.to_string())))
            }
            _ => None,
        },
        // The index gives every scalar a text face, whatever its TOML type.
        _ => match current {
            toml::Value::String(value) => Some(Comparable::Text(Cow::Borrowed(value))),
            toml::Value::Integer(value) => Some(Comparable::Text(Cow::Owned(value.to_string()))),
            toml::Value::Float(value) => Some(Comparable::Text(Cow::Owned(value.to_string()))),
            toml::Value::Boolean(value) => Some(Comparable::Text(Cow::Owned(value.to_string()))),
            toml::Value::Datetime(value) => Some(Comparable::Text(Cow::Owned(value.to_string()))),
            toml::Value::Array(_) | toml::Value::Table(_) => None,
        },
    }
}

fn expected_scalar(
    property_type: PropertyType,
    value: &serde_json::Value,
) -> Option<Comparable<'_>> {
    match property_type {
        PropertyType::Number | PropertyType::Rating => value.as_f64().map(Comparable::Number),
        PropertyType::Bool => value.as_bool().map(Comparable::Bool),
        _ => match value {
            serde_json::Value::String(value) => Some(Comparable::Text(Cow::Borrowed(value))),
            serde_json::Value::Number(value) => {
                Some(Comparable::Text(Cow::Owned(value.to_string())))
            }
            serde_json::Value::Bool(value) => Some(Comparable::Text(Cow::Owned(value.to_string()))),
            _ => None,
        },
    }
}

fn scalar_matches(
    current: Option<Comparable<'_>>,
    property_type: PropertyType,
    op: Op,
    value: &serde_json::Value,
    contains_is_membership: bool,
    today: chrono::NaiveDate,
) -> bool {
    match op {
        Op::IsEmpty => return current.is_none(),
        Op::NotEmpty => return current.is_some(),
        _ => {}
    }
    if op.is_relative_date() {
        if !property_type.supports_relative_date() {
            return false;
        }
        let Some((start, end)) = relative_date_window(op, today) else {
            return false;
        };
        return current
            .as_ref()
            .and_then(|value| date_face(&comparable_sql_text(value)))
            .is_some_and(|day| start <= day && day < end);
    }
    if matches!(op, Op::Contains | Op::NotContains) && !property_type.supports_contains() {
        return false;
    }
    let Some(current) = current else {
        return matches!(op, Op::Ne | Op::NotContains)
            && expected_scalar(property_type, value).is_some();
    };
    match op {
        Op::In => value
            .as_array()
            .and_then(|values| {
                values.iter().try_fold(false, |matched, value| {
                    expected_scalar(property_type, value)
                        .map(|expected| matched || scalar_equal(&current, &expected))
                })
            })
            .unwrap_or(false),
        Op::Contains if !property_type.supports_contains() => false,
        Op::Contains => expected_scalar(property_type, value).is_some_and(|expected| {
            if contains_is_membership {
                scalar_equal(&current, &expected)
            } else {
                sql_contains(&current, &expected)
            }
        }),
        Op::NotContains if !property_type.supports_contains() => false,
        Op::NotContains => expected_scalar(property_type, value).is_some_and(|expected| {
            if contains_is_membership {
                !scalar_equal(&current, &expected)
            } else {
                !sql_contains(&current, &expected)
            }
        }),
        Op::StartsWith | Op::EndsWith if !property_type.supports_affix() => false,
        Op::StartsWith => expected_scalar(property_type, value)
            .is_some_and(|expected| sql_affix(&current, &expected, true)),
        Op::EndsWith => expected_scalar(property_type, value)
            .is_some_and(|expected| sql_affix(&current, &expected, false)),
        Op::LinksTo => false,
        _ => expected_scalar(property_type, value).is_some_and(|expected| {
            let ordering = scalar_ordering(&current, &expected);
            match (op, ordering) {
                (Op::Eq, Some(std::cmp::Ordering::Equal)) => true,
                (Op::Ne, Some(ordering)) => ordering != std::cmp::Ordering::Equal,
                (Op::Ne, None) => true,
                (Op::Lt, Some(std::cmp::Ordering::Less)) => true,
                (Op::Lte, Some(ordering)) => ordering != std::cmp::Ordering::Greater,
                (Op::Gt, Some(std::cmp::Ordering::Greater)) => true,
                (Op::Gte, Some(ordering)) => ordering != std::cmp::Ordering::Less,
                _ => false,
            }
        }),
    }
}

fn scalar_equal(left: &Comparable<'_>, right: &Comparable<'_>) -> bool {
    scalar_ordering(left, right) == Some(std::cmp::Ordering::Equal)
}

fn scalar_ordering(left: &Comparable<'_>, right: &Comparable<'_>) -> Option<std::cmp::Ordering> {
    match (left, right) {
        (Comparable::Text(left), Comparable::Text(right)) => Some(left.cmp(right)),
        (Comparable::Number(left), Comparable::Number(right)) => left.partial_cmp(right),
        (Comparable::Bool(left), Comparable::Bool(right)) => Some(left.cmp(right)),
        _ => None,
    }
}

fn sql_contains(current: &Comparable<'_>, expected: &Comparable<'_>) -> bool {
    let current = comparable_sql_text(current);
    let expected = comparable_sql_text(expected);
    if expected.is_empty() {
        return true;
    }
    current
        .as_bytes()
        .windows(expected.len())
        .any(|window| window.eq_ignore_ascii_case(expected.as_bytes()))
}

/// SQLite `LIKE ? || '%'` / `LIKE '%' || ?` semantics: ASCII case-insensitive
/// prefix or suffix match on the value's text face.
fn sql_affix(current: &Comparable<'_>, expected: &Comparable<'_>, prefix: bool) -> bool {
    let current = comparable_sql_text(current);
    let expected = comparable_sql_text(expected);
    if expected.len() > current.len() {
        return false;
    }
    let window = if prefix {
        &current.as_bytes()[..expected.len()]
    } else {
        &current.as_bytes()[current.len() - expected.len()..]
    };
    window.eq_ignore_ascii_case(expected.as_bytes())
}

fn comparable_sql_text<'a>(value: &'a Comparable<'_>) -> Cow<'a, str> {
    match value {
        Comparable::Text(value) => Cow::Borrowed(value.as_ref()),
        Comparable::Number(value) => Cow::Owned(value.to_string()),
        Comparable::Bool(value) => Cow::Borrowed(if *value { "1" } else { "0" }),
    }
}

/// The in-process collection of parsed bases plus per-file diagnostics.
///
/// Loaded from `<vault>/bases/*.base.toml` before the first index build (the
/// linkable-set epoch depends on it). Broken files contribute diagnostics but
/// never poison the rest of the registry.
#[derive(Debug, Default, Clone)]
pub struct BaseRegistry {
    pub bases: Vec<BaseDefinition>,
    pub diagnostics: Vec<BaseDiagnostic>,
}

impl BaseRegistry {
    /// Parse every `bases/*.base.toml` under the vault root, in filename
    /// order. A missing `bases/` directory yields an empty registry.
    pub fn load(vault_root: &Path) -> Self {
        let mut registry = BaseRegistry::default();
        let dir = vault_root.join("bases");
        let Ok(entries) = std::fs::read_dir(&dir) else {
            return registry;
        };
        let mut paths: Vec<_> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| {
                p.is_file()
                    && p.file_name()
                        .and_then(|n| n.to_str())
                        .is_some_and(|n| n.ends_with(".base.toml"))
            })
            .collect();
        paths.sort();

        for path in paths {
            let content = match std::fs::read_to_string(&path) {
                Ok(c) => c,
                Err(e) => {
                    registry.diagnostics.push(BaseDiagnostic {
                        slug: slug_from_path(&path),
                        severity: BaseDiagnosticSeverity::Error,
                        path: None,
                        message: format!("cannot read base file: {e}"),
                    });
                    continue;
                }
            };
            let (base, mut diagnostics) = parse_base(&path, &content);
            registry.diagnostics.append(&mut diagnostics);
            if let Some(base) = base {
                if registry.bases.iter().any(|b| b.slug == base.slug) {
                    registry.diagnostics.push(BaseDiagnostic {
                        slug: base.slug.clone(),
                        severity: BaseDiagnosticSeverity::Error,
                        path: None,
                        message: format!("duplicate base slug `{}`", base.slug),
                    });
                } else {
                    registry.bases.push(base);
                }
            }
        }
        registry
    }

    pub fn get(&self, slug: &str) -> Option<&BaseDefinition> {
        self.bases.iter().find(|b| b.slug == slug)
    }

    /// Keys of every relation-typed property declared by any base.
    pub fn relation_property_keys(&self) -> Vec<String> {
        let mut keys: Vec<String> = self
            .bases
            .iter()
            .flat_map(|b| b.file.properties.iter())
            .filter(|(_, def)| def.property_type == PropertyType::Relation)
            .map(|(k, _)| k.clone())
            .collect();
        keys.sort();
        keys.dedup();
        keys
    }
}

use clep_index::index::{LinkablePropertiesProvider, merge_linkable_properties};

/// Config, built-ins and every `type = "relation"` property declared in
/// `bases/*.base.toml`. The server, LSP and doctor inject this into the index.
pub struct BaseLinkableProperties;

impl LinkablePropertiesProvider for BaseLinkableProperties {
    fn linkable_properties(&self, vault: &Vault) -> Vec<String> {
        let registry = BaseRegistry::load(vault.root());
        effective_linkable_properties(&vault.config().vault.linkable_properties, &registry)
    }
}

/// The effective linkable set given an already-loaded registry.
pub fn effective_linkable_properties(
    config_linkable: &[String],
    registry: &BaseRegistry,
) -> Vec<String> {
    merge_linkable_properties(config_linkable, &registry.relation_property_keys())
}

/// Derive the base slug from its file path (`bases/reading.base.toml` →
/// `reading`).
pub fn slug_from_path(path: &Path) -> String {
    let name = path.file_name().and_then(|n| n.to_str()).unwrap_or("");
    name.strip_suffix(".base.toml")
        .unwrap_or_else(|| name.strip_suffix(".toml").unwrap_or(name))
        .to_string()
}

/// Parse and validate one base file.
///
/// Returns the definition (if the TOML parses) plus any diagnostics.
/// Validation problems are advisory: an invalid declaration is reported but
/// the base is still listed. Broken TOML yields `(None, [file-level diag])`.
pub fn parse_base(path: &Path, content: &str) -> (Option<BaseDefinition>, Vec<BaseDiagnostic>) {
    let slug = slug_from_path(path);
    let mut diagnostics = Vec::new();

    let raw: RawBaseFile = match toml::from_str(content) {
        Ok(f) => f,
        Err(e) => {
            diagnostics.push(BaseDiagnostic {
                slug: slug.clone(),
                severity: BaseDiagnosticSeverity::Error,
                path: None,
                message: format!("invalid base file: {e}"),
            });
            return (None, diagnostics);
        }
    };

    // Convert properties one at a time: a bad declaration is dropped with a
    // diagnostic; the base itself stays listed.
    let mut properties = Vec::with_capacity(raw.properties.len());
    for (key, value) in raw.properties {
        match value.try_into::<PropertyDefinition>() {
            Ok(def) => properties.push((key, def)),
            Err(e) => diagnostics.push(BaseDiagnostic {
                slug: slug.clone(),
                severity: BaseDiagnosticSeverity::Error,
                path: Some(format!("properties.{key}")),
                message: format!("property `{key}`: invalid declaration ({e})"),
            }),
        }
    }

    let file = BaseFile {
        name: raw.name,
        description: raw.description,
        hide_member_properties: raw.hide_member_properties,
        title_template: raw.title_template,
        filter: raw.filter,
        preview: raw.preview,
        properties,
        views: raw.views,
        templates: raw.templates,
    };
    let result = validate_definition(&slug, file);
    diagnostics.extend(result.diagnostics);
    (Some(result.definition), diagnostics)
}

/// The field names a title template interpolates, in order of appearance.
/// `{field}` is the only construct; anything unbalanced is left as literal
/// text, which keeps a half-typed template from raising diagnostics on every
/// keystroke.
pub fn title_template_fields(template: &str) -> Vec<String> {
    let mut fields = Vec::new();
    let mut rest = template;
    while let Some(open) = rest.find('{') {
        let after = &rest[open + 1..];
        let Some(close) = after.find('}') else { break };
        let placeholder = after[..close].trim();
        if !placeholder.is_empty() && !placeholder.contains('{') {
            fields.push(placeholder.to_owned());
        }
        rest = &after[close + 1..];
    }
    fields
}

fn is_currency_code(code: &str) -> bool {
    // Active ISO 4217 currencies, funds and precious-metal units.
    const CODES: &str = "AED AFN ALL AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BHD BIF BMD BND BOB BOV BRL BSD BTN BWP BYN BZD CAD CDF CHE CHF CHW CLF CLP CNY COP COU CRC CUP CVE CZK DJF DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GNF GTQ GYD HKD HNL HTG HUF IDR ILS INR IQD IRR ISK JMD JOD JPY KES KGS KHR KMF KPW KRW KWD KYD KZT LAK LBP LKR LRD LSL LYD MAD MDL MGA MKD MMK MNT MOP MRU MUR MVR MWK MXN MXV MYR MZN NAD NGN NIO NOK NPR NZD OMR PAB PEN PGK PHP PKR PLN PYG QAR RON RSD RUB RWF SAR SBD SCR SDG SEK SGD SHP SLE SOS SRD SSP STN SVC SYP SZL THB TJS TMT TND TOP TRY TTD TWD TZS UAH UGX USD USN UYI UYU UYW UZS VED VES VND VUV WST XAF XAG XAU XBA XBB XBC XBD XCD XCG XDR XOF XPD XPF XPT XSU XTS XUA XXX YER ZAR ZMW ZWG";
    CODES.split_ascii_whitespace().any(|known| code == known)
}

/// Whether a custom frontmatter key can be written by member creation without
/// changing a system-owned field or bypassing its dedicated mutation path.
pub fn is_creation_property_writable(key: &str) -> bool {
    !matches!(
        key,
        "id" | "path"
            | "title"
            | "project"
            | "tags"
            | "aliases"
            | "created_at"
            | "updated_at"
            | "encryption"
            | "conversation"
            | "body"
            | "type"
            | "readonly"
    )
}

fn validate_template_field(
    base: &BaseDefinition,
    field: &str,
    value: &serde_json::Value,
) -> Result<(), String> {
    let system = field.strip_prefix("sys.").unwrap_or(field);
    if !field.starts_with("prop.") && SYSTEM_FIELDS.contains(&system) {
        let valid = match system {
            "title" => value.as_str().is_some_and(|value| !value.trim().is_empty()),
            "kind" => value
                .as_str()
                .and_then(clep_vault::kind::Kind::from_token)
                .is_some(),
            "project" => value.as_str().is_some(),
            "tags" | "aliases" => value
                .as_array()
                .is_some_and(|values| values.iter().all(serde_json::Value::is_string)),
            _ => {
                return Err(format!(
                    "template field `{field}` is not writable during creation"
                ));
            }
        };
        return if valid {
            Ok(())
        } else {
            Err(format!("template field `{field}` has an invalid value"))
        };
    }
    let key = field.strip_prefix("prop.").unwrap_or(field);
    if !is_creation_property_writable(key) {
        return Err(format!(
            "template property `{field}` cannot be written during member creation"
        ));
    }
    let definition = base
        .declared_property(key)
        .ok_or_else(|| format!("template references undeclared property `{field}`"))?;
    crate::property_value::coerce_property_value(key, value, definition)
        .map(|_| ())
        .map_err(|error| error.to_string())
}

fn validate(base: &BaseDefinition, diagnostics: &mut Vec<BaseDiagnostic>) {
    let mut push = |severity: BaseDiagnosticSeverity, path: Option<String>, message: String| {
        diagnostics.push(BaseDiagnostic {
            slug: base.slug.clone(),
            severity,
            path,
            message,
        })
    };

    if base.file.name.trim().is_empty() {
        push(
            BaseDiagnosticSeverity::Error,
            Some("name".to_string()),
            "base name must not be empty".to_string(),
        );
    }

    if let Some(template) = &base.file.title_template {
        if template.trim().is_empty() {
            push(
                BaseDiagnosticSeverity::Error,
                Some("title_template".to_string()),
                "title template must not be empty".to_string(),
            );
        } else {
            let context = QueryContext::for_base(base);
            for placeholder in title_template_fields(template) {
                // A placeholder must name something a member draft can fill: a
                // declared/built-in property or a system field. An unknown name
                // resolves as a raw page property for filtering, but nothing
                // would ever fill it at creation time.
                let bare = placeholder
                    .strip_prefix("prop.")
                    .unwrap_or(placeholder.as_str());
                let fillable = base.property(bare).is_some()
                    || matches!(
                        resolve_field(&placeholder, &context),
                        Ok(ResolvedField::Sys(_))
                    );
                if !fillable {
                    push(
                        BaseDiagnosticSeverity::Error,
                        Some("title_template".to_string()),
                        format!("title template references unknown field `{placeholder}`"),
                    );
                }
            }
        }
    }

    let mut property_keys = HashSet::new();
    for (property_index, (key, _)) in base.file.properties.iter().enumerate() {
        if !property_keys.insert(key.as_str()) {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("properties[{property_index}].key")),
                format!("duplicate property key `{key}`"),
            );
        }
        if key == BODY_COLUMN {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("properties.{key}")),
                format!("property name `{BODY_COLUMN}` is reserved"),
            );
        }
    }
    for (key, definition) in &base.file.properties {
        let path = format!("properties.{key}");
        if let Some(max) = definition.max
            && (definition.property_type != PropertyType::Rating || !(1..=10).contains(&max))
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("{path}.max")),
                "max must be from 1 to 10 and is only valid for rating properties".into(),
            );
        }
        if definition.property_type == PropertyType::Status {
            let mut values = HashSet::new();
            for option in &definition.options {
                if option.value().trim().is_empty() || !values.insert(option.value()) {
                    push(
                        BaseDiagnosticSeverity::Error,
                        Some(format!("{path}.options")),
                        "status option values must be nonempty and unique".into(),
                    );
                    break;
                }
            }
        } else if definition
            .options
            .iter()
            .any(|option| option.group().is_some())
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("{path}.options")),
                "grouped options are only valid for status properties".into(),
            );
        }
        if definition.default.is_some() && !is_creation_property_writable(key) {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("{path}.default")),
                format!(
                    "property `{key}` cannot have a creation default because it is system-owned"
                ),
            );
        }
        if let Some(value) = &definition.default
            && let Err(error) = crate::property_value::coerce_property_value(key, value, definition)
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("{path}.default")),
                error.to_string(),
            );
        }
        let has_presentation = definition.format.is_some()
            || definition.currency.is_some()
            || definition.display.is_some()
            || definition.target.is_some();
        if has_presentation && definition.property_type != PropertyType::Number {
            push(
                BaseDiagnosticSeverity::Error,
                Some(path.clone()),
                "number presentation is only valid for number properties".into(),
            );
        }
        if definition
            .target
            .is_some_and(|target| !target.is_finite() || target <= 0.0)
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("{path}.target")),
                "target must be a positive finite number".into(),
            );
        }
        if definition.format == Some(NumberFormat::Currency) {
            if !definition.currency.as_deref().is_some_and(is_currency_code) {
                push(
                    BaseDiagnosticSeverity::Error,
                    Some(format!("{path}.currency")),
                    "currency format requires a recognized uppercase ISO 4217 currency code".into(),
                );
            }
        } else if definition.currency.is_some() {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("{path}.currency")),
                "currency is only valid with currency format".into(),
            );
        }
    }
    let mut template_names = HashSet::new();
    for (index, template) in base.file.templates.iter().enumerate() {
        let path = format!("templates[{index}]");
        if template.name.trim().is_empty() || !template_names.insert(template.name.as_str()) {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("{path}.name")),
                "template name must be nonempty and unique".into(),
            );
        }
        for (field, value) in &template.fields {
            if let Err(message) = validate_template_field(base, field, value) {
                push(
                    BaseDiagnosticSeverity::Error,
                    Some(format!("{path}.fields.{field}")),
                    message,
                );
            }
        }
    }

    let mut preview_fields = HashSet::new();
    for (preview_index, definition) in base.file.preview.iter().enumerate() {
        if definition
            .label
            .as_deref()
            .is_some_and(|label| label.trim().is_empty())
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("preview[{preview_index}].label")),
                "preview label must not be empty".to_string(),
            );
        }
        let path = format!("preview[{preview_index}].field");
        if definition.field.trim().is_empty() {
            push(
                BaseDiagnosticSeverity::Error,
                Some(path),
                "preview field must not be empty".to_string(),
            );
            continue;
        }
        if let Some(identity) =
            validate_projection_field(base, &definition.field, &path, "preview", &mut push)
            && !preview_fields.insert(identity)
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(path),
                format!("duplicate preview field `{}`", definition.field),
            );
        }
    }

    // Filter fields referencing undeclared properties are a warning (the
    // vault may legitimately carry keys the base doesn't declare); op/type
    // mismatches are hard facts.
    if let Some(filter) = &base.file.filter {
        validate_filter(base, filter, "filter", "filter", &mut push);
    }

    for (view_index, view) in base.file.views.iter().enumerate() {
        if view.name.trim().is_empty() {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("views[{view_index}].name")),
                "view name must not be empty".to_string(),
            );
        }
        if base.file.views[..view_index]
            .iter()
            .any(|seen| seen.name.eq_ignore_ascii_case(&view.name))
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("views[{view_index}].name")),
                format!("duplicate view name `{}`", view.name),
            );
        }
        match &view.layout {
            ViewLayout::Unknown(_) => continue, // Layout-specific settings belong to the newer client.
            ViewLayout::Board => {
                use crate::query::{QueryContext, ResolvedField, is_groupable, resolve_field};
                let field = view
                    .group_by
                    .as_deref()
                    .and_then(|field| resolve_field(field, &QueryContext::for_base(base)).ok());
                let compatible = match field {
                    Some(field @ ResolvedField::Sys(_)) => is_groupable(&field),
                    Some(ResolvedField::Prop { ty, .. }) => {
                        matches!(ty, PropertyType::Select | PropertyType::Status)
                    }
                    None => false,
                };
                if !compatible {
                    push(
                        BaseDiagnosticSeverity::Error,
                        Some(format!("views[{view_index}].group_by")),
                        "board group_by must name a select or status property, or a scalar system field".into(),
                    );
                }
            }
            ViewLayout::Table => {}
        }
        for (field, label) in &view.labels {
            let path = format!("views[{view_index}].labels.{field}");
            if label.trim().is_empty() {
                push(
                    BaseDiagnosticSeverity::Error,
                    Some(path.clone()),
                    format!("view `{}` label for `{field}` must not be empty", view.name),
                );
            }
            validate_projection_field(
                base,
                field,
                &path,
                &format!("view `{}` label", view.name),
                &mut push,
            );
        }
        let mut body_seen = false;
        for (column_index, column) in view.columns.iter().enumerate() {
            if !is_body_field_reference(column) {
                continue;
            }
            let path = Some(format!("views[{view_index}].columns[{column_index}]"));
            if column != BODY_COLUMN {
                push(
                    BaseDiagnosticSeverity::Error,
                    path.clone(),
                    format!("noncanonical body column `{column}`; use `{BODY_COLUMN}`"),
                );
            }
            if std::mem::replace(&mut body_seen, true) {
                push(
                    BaseDiagnosticSeverity::Error,
                    path,
                    format!("duplicate `{BODY_COLUMN}` column in view `{}`", view.name),
                );
            }
        }
        if let Some(filter) = &view.filter {
            validate_filter(
                base,
                filter,
                &format!("views[{view_index}].filter"),
                &format!("view `{}` filter", view.name),
                &mut push,
            );
        }
        for (rule_index, rule) in view.color_rules.iter().enumerate() {
            let path = format!("views[{view_index}].color_rules[{rule_index}].filter");
            validate_filter(base, &rule.filter, &path, "color rule", &mut push);
            if let Err(error) = crate::query::compile_filter(
                &rule.filter,
                &crate::query::QueryContext::for_base(base),
            ) {
                push(BaseDiagnosticSeverity::Error, Some(path), error.to_string());
            }
        }
        for (metric_index, metric) in view.metrics.iter().enumerate() {
            let path = format!("views[{view_index}].metrics[{metric_index}]");
            if metric
                .label
                .as_deref()
                .is_some_and(|label| label.trim().is_empty())
            {
                push(
                    BaseDiagnosticSeverity::Error,
                    Some(format!("{path}.label")),
                    "metric label must not be empty".into(),
                );
            }
            if let Err(error) =
                crate::query::validate_metric(metric, &crate::query::QueryContext::for_base(base))
            {
                push(BaseDiagnosticSeverity::Error, Some(path), error);
            }
        }
        for (sort_index, sort) in view.sort.iter().enumerate() {
            validate_sort_field(
                base,
                &sort.field,
                &format!("views[{view_index}].sort[{sort_index}].field"),
                &format!("view `{}` sort", view.name),
                &mut push,
            );
        }
        if let Some(group_by) = &view.group_by
            && matches!(
                crate::query::resolve_field(group_by, &crate::query::QueryContext::for_base(base)),
                Err(crate::query::QueryError::ProjectionOnlyBody)
            )
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(format!("views[{view_index}].group_by")),
                format!(
                    "view `{}` group: {}",
                    view.name,
                    crate::query::QueryError::ProjectionOnlyBody
                ),
            );
        }
        if let Some(group_by) = &view.group_by
            && let Some(def) = base.property(group_by)
            && matches!(
                def.property_type,
                PropertyType::Number
                    | PropertyType::Rating
                    | PropertyType::Relation
                    | PropertyType::MultiSelect
            )
        {
            push(
                BaseDiagnosticSeverity::Warning,
                Some(format!("views[{view_index}].group_by")),
                format!(
                    "view `{}` groups by `{group_by}` ({:?}), which is not a groupable type",
                    view.name, def.property_type
                ),
            );
        }
        for (aggregate_index, aggregate) in view.aggregates.iter().enumerate() {
            if aggregate.field.as_deref().is_some_and(|field| {
                matches!(
                    crate::query::resolve_field(field, &crate::query::QueryContext::for_base(base)),
                    Err(crate::query::QueryError::ProjectionOnlyBody)
                )
            }) {
                push(
                    BaseDiagnosticSeverity::Error,
                    Some(format!(
                        "views[{view_index}].aggregates[{aggregate_index}].field"
                    )),
                    format!(
                        "view `{}` aggregate: {}",
                        view.name,
                        crate::query::QueryError::ProjectionOnlyBody
                    ),
                );
            }
            if aggregate.function.requires_field() && aggregate.field.is_none() {
                push(
                    BaseDiagnosticSeverity::Warning,
                    Some(format!(
                        "views[{view_index}].aggregates[{aggregate_index}].field"
                    )),
                    format!(
                        "view `{}`: aggregate `{}` requires a field",
                        view.name,
                        aggregate.function.as_str()
                    ),
                );
            }
            if let Some(field) = aggregate.field.as_deref()
                && let Ok(resolved) =
                    crate::query::resolve_field(field, &crate::query::QueryContext::for_base(base))
            {
                let path = Some(format!(
                    "views[{view_index}].aggregates[{aggregate_index}].field"
                ));
                if matches!(
                    resolved,
                    crate::query::ResolvedField::Sys(
                        crate::query::SysField::Tags | crate::query::SysField::Aliases
                    )
                ) {
                    push(
                        BaseDiagnosticSeverity::Warning,
                        path,
                        format!(
                            "view `{}`: aggregate `{}` cannot fold the multi-valued system field `{field}`",
                            view.name,
                            aggregate.function.as_str()
                        ),
                    );
                } else if aggregate.function.is_fold() {
                    let ty = match resolved {
                        crate::query::ResolvedField::Prop { ty, .. } => ty,
                        crate::query::ResolvedField::Sys(sys) => sys.property_type(),
                    };
                    if !ty.is_ordered() {
                        push(
                            BaseDiagnosticSeverity::Warning,
                            path,
                            format!(
                                "view `{}`: aggregate `{}` needs a number, date, or datetime field, not `{field}` ({ty:?})",
                                view.name,
                                aggregate.function.as_str()
                            ),
                        );
                    }
                }
            }
        }
    }
}

fn validate_projection_field(
    base: &BaseDefinition,
    field: &str,
    path: &str,
    context: &str,
    push: &mut impl FnMut(BaseDiagnosticSeverity, Option<String>, String),
) -> Option<crate::query::ProjectionFieldIdentity> {
    use crate::query::{ProjectionFieldIdentity, resolve_projection_field};

    match resolve_projection_field(field) {
        Ok(identity) => {
            if let ProjectionFieldIdentity::Property(key) = &identity
                && base.property(key).is_none()
            {
                push(
                    BaseDiagnosticSeverity::Warning,
                    Some(path.to_string()),
                    format!(
                        "{context}: property `{key}` is not declared in [properties] and is unavailable"
                    ),
                );
            }
            Some(identity)
        }
        Err(error) => {
            push(
                BaseDiagnosticSeverity::Warning,
                Some(path.to_string()),
                format!("{context}: {error}"),
            );
            None
        }
    }
}

fn validate_sort_field(
    base: &BaseDefinition,
    field: &str,
    path: &str,
    context: &str,
    push: &mut impl FnMut(BaseDiagnosticSeverity, Option<String>, String),
) {
    use crate::query::{QueryContext, ResolvedField, resolve_field};

    match resolve_field(field, &QueryContext::for_base(base)) {
        Ok(ResolvedField::Sys(sys)) if !sys.is_scalar_sortable() => push(
            BaseDiagnosticSeverity::Error,
            Some(path.to_string()),
            format!(
                "{context}: system field `{}` is not scalar-sortable",
                sys.as_str()
            ),
        ),
        Ok(ResolvedField::Prop { key, ty })
            if base.property(&key).is_some() && !ty.is_scalar_sortable() =>
        {
            push(
                BaseDiagnosticSeverity::Error,
                Some(path.to_string()),
                format!("{context}: property `{key}` ({ty:?}) is not scalar-sortable"),
            );
        }
        Err(error) => push(
            BaseDiagnosticSeverity::Error,
            Some(path.to_string()),
            format!("{context}: {error}"),
        ),
        _ => {}
    }
}

fn validate_filter(
    base: &BaseDefinition,
    filter: &Filter,
    path: &str,
    context: &str,
    push: &mut impl FnMut(BaseDiagnosticSeverity, Option<String>, String),
) {
    match filter {
        Filter::All(children) => {
            for (index, child) in children.iter().enumerate() {
                validate_filter(base, child, &format!("{path}.all[{index}]"), context, push);
            }
        }
        Filter::Any(children) => {
            for (index, child) in children.iter().enumerate() {
                validate_filter(base, child, &format!("{path}.any[{index}]"), context, push);
            }
        }
        Filter::Not(child) => {
            validate_filter(base, child, &format!("{path}.not"), context, push);
        }
        Filter::Cmp { field, op, value } => {
            if matches!(
                resolve_field(field, &QueryContext::for_base(base)),
                Err(QueryError::ProjectionOnlyBody)
            ) {
                push(
                    BaseDiagnosticSeverity::Error,
                    Some(format!("{path}.field")),
                    format!("{context}: {}", QueryError::ProjectionOnlyBody),
                );
                return;
            }
            if op.is_valueless() && !value.is_null() {
                push(
                    BaseDiagnosticSeverity::Warning,
                    Some(format!("{path}.value")),
                    format!("{context}: op `{}` does not accept a value", op.as_str()),
                );
            }
            if op.status_group().is_some()
                && !matches!(
                    resolve_field(field, &QueryContext::for_base(base)),
                    Ok(ResolvedField::Prop {
                        ty: PropertyType::Status,
                        ..
                    })
                )
            {
                push(
                    BaseDiagnosticSeverity::Error,
                    Some(format!("{path}.op")),
                    format!(
                        "{context}: op `{}` requires a declared status property",
                        op.as_str()
                    ),
                );
                return;
            }
            if matches!(op, Op::Contains | Op::NotContains) {
                use crate::query::{QueryContext, ResolvedField, resolve_field};

                let query_context = QueryContext::for_base(base);
                let supported = match resolve_field(field, &query_context) {
                    Ok(ResolvedField::Sys(sys)) => sys.supports_contains(),
                    Ok(ResolvedField::Prop { ty, .. }) => ty.supports_contains(),
                    Err(_) => false,
                };
                if !supported {
                    push(
                        BaseDiagnosticSeverity::Error,
                        Some(format!("{path}.op")),
                        format!(
                            "{context}: op `{}` is not valid for non-text field `{field}`",
                            op.as_str()
                        ),
                    );
                    return;
                }
            }
            if op.is_relative_date() {
                use crate::query::{QueryContext, ResolvedField, resolve_field};

                let supported = match resolve_field(field, &QueryContext::for_base(base)) {
                    Ok(ResolvedField::Sys(sys)) => sys.supports_relative_date(),
                    Ok(ResolvedField::Prop { ty, .. }) => ty.supports_relative_date(),
                    Err(_) => false,
                };
                if !supported {
                    push(
                        BaseDiagnosticSeverity::Error,
                        Some(format!("{path}.op")),
                        format!(
                            "{context}: op `{}` is only valid for date fields, not `{field}`",
                            op.as_str()
                        ),
                    );
                    return;
                }
            }
            if op.is_affix() {
                use crate::query::{QueryContext, ResolvedField, resolve_field};

                let supported = match resolve_field(field, &QueryContext::for_base(base)) {
                    Ok(ResolvedField::Sys(sys)) => sys.supports_affix(),
                    Ok(ResolvedField::Prop { ty, .. }) => ty.supports_affix(),
                    Err(_) => false,
                };
                if !supported {
                    push(
                        BaseDiagnosticSeverity::Error,
                        Some(format!("{path}.op")),
                        format!(
                            "{context}: op `{}` is only valid for text fields, not `{field}`",
                            op.as_str()
                        ),
                    );
                    return;
                }
            }
            if *op == Op::LinksTo {
                use crate::query::{QueryContext, ResolvedField, resolve_field};

                let query_context = QueryContext::for_base(base);
                let supported = matches!(
                    resolve_field(field, &query_context),
                    Ok(ResolvedField::Prop { ty, .. }) if ty.supports_links_to()
                );
                if !supported {
                    push(
                        BaseDiagnosticSeverity::Error,
                        Some(format!("{path}.op")),
                        format!(
                            "{context}: op `links_to` is only valid for relation field `{field}`"
                        ),
                    );
                    return;
                }
                if !value.is_string() {
                    push(
                        BaseDiagnosticSeverity::Error,
                        Some(format!("{path}.value")),
                        format!("{context}: op `links_to` expects a string target"),
                    );
                    return;
                }
            }
            use crate::query::{QueryContext, QueryError, ResolvedField, resolve_field};

            match resolve_field(field, &QueryContext::for_base(base)) {
                Ok(ResolvedField::Sys(_)) => {}
                Ok(ResolvedField::Prop { key, ty }) => {
                    if base.property(&key).is_some() {
                        if op.is_ordering() && !ty.is_ordered() {
                            push(
                                BaseDiagnosticSeverity::Warning,
                                Some(format!("{path}.op")),
                                format!("{context}: `{op:?}` cannot order `{key}` ({ty:?})"),
                            );
                        }
                    } else {
                        push(
                            BaseDiagnosticSeverity::Warning,
                            Some(format!("{path}.field")),
                            format!(
                                "{context}: field `{key}` is not declared in [properties] (matching against raw vault values)"
                            ),
                        );
                    }
                }
                Err(error) => push(
                    BaseDiagnosticSeverity::Error,
                    Some(format!("{path}.field")),
                    format!("{context}: {error}"),
                ),
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    const READING_BASE: &str = r#"
# bases/reading.base.toml
name = "Reading Log"
description = "Books in flight and their wake."

[filter]
all = [ { field = "kind", op = "eq", value = "BOOK" } ]

[properties]
author   = { type = "text" }
status   = { type = "select", options = ["queued", "reading", "finished", "abandoned"] }
rating   = { type = "number" }
pages    = { type = "number" }
progress = { type = "number" }
started  = { type = "date" }
finished = { type = "date" }
series   = { type = "relation" }
themes   = { type = "multi_select", options = [] }   # empty options = open vocabulary

[[views]]
name = "Continues"
layout = "table"
filter = { field = "status", op = "eq", value = "reading" }
sort = [ { field = "started", dir = "desc" } ]
columns = ["title", "author", "progress", "pages"]

[[views]]
name = "Shelf"
layout = "table"
group_by = "status"
aggregates = [ { fn = "count" }, { fn = "avg", field = "rating" } ]
sort = [ { field = "finished", dir = "desc" } ]
columns = ["title", "author", "rating", "finished"]
"#;

    fn path(s: &str) -> PathBuf {
        PathBuf::from(s)
    }

    fn parsed(content: &str) -> (Option<BaseDefinition>, Vec<BaseDiagnostic>) {
        parse_base(&path("bases/templated.base.toml"), content)
    }

    #[test]
    fn a_title_template_round_trips_through_the_file() {
        let (base, diagnostics) = parsed(
            r#"
name = "Reading"
title_template = "{author} — {work}"
[properties]
author = { type = "text" }
work = { type = "text" }
[[views]]
name = "All"
"#,
        );
        let base = base.expect("base parses");
        assert!(diagnostics.is_empty(), "no diagnostics: {diagnostics:?}");
        assert_eq!(
            base.file.title_template.as_deref(),
            Some("{author} — {work}")
        );
        let serialized = toml::to_string(&base.file).expect("serializes");
        assert!(
            serialized.contains(r#"title_template = "{author} — {work}""#),
            "template survives a write: {serialized}"
        );
    }

    #[test]
    fn a_blank_title_template_is_an_error() {
        let (_, diagnostics) = parsed(
            r#"
name = "Reading"
title_template = "   "
[[views]]
name = "All"
"#,
        );
        assert_eq!(
            diagnostics
                .iter()
                .map(|diagnostic| (diagnostic.path.as_deref(), diagnostic.message.as_str()))
                .collect::<Vec<_>>(),
            vec![(Some("title_template"), "title template must not be empty")]
        );
    }

    #[test]
    fn a_template_placeholder_must_name_a_usable_field() {
        let (_, diagnostics) = parsed(
            r#"
name = "Reading"
title_template = "{author} — {nonesuch}"
[properties]
author = { type = "text" }
[[views]]
name = "All"
"#,
        );
        assert_eq!(
            diagnostics
                .iter()
                .map(|diagnostic| diagnostic.message.as_str())
                .collect::<Vec<_>>(),
            vec!["title template references unknown field `nonesuch`"]
        );
    }

    #[test]
    fn a_template_may_reference_system_fields() {
        let (_, diagnostics) = parsed(
            r#"
name = "Journals"
title_template = "{kind} — {project}"
[[views]]
name = "All"
"#,
        );
        assert!(diagnostics.is_empty(), "no diagnostics: {diagnostics:?}");
    }

    fn base_file_with_views<const N: usize>(names: [&str; N]) -> BaseFile {
        BaseFile {
            name: "Reading".to_string(),
            description: None,
            hide_member_properties: false,
            title_template: None,
            filter: None,
            properties: Vec::new(),
            preview: Vec::new(),
            templates: Vec::new(),
            views: names
                .into_iter()
                .map(|name| ViewDefinition {
                    color_rules: Vec::new(),
                    metrics: Vec::new(),
                    name: name.to_string(),
                    layout: ViewLayout::Table,
                    labels: BTreeMap::new(),
                    filter: None,
                    sort: Vec::new(),
                    group_by: None,
                    aggregates: Vec::new(),
                    columns: Vec::new(),
                })
                .collect(),
        }
    }

    #[test]
    fn aggregate_fold_on_non_numeric_property_warns() {
        let mut file = base_file_with_views(["All"]);
        file.properties = vec![(
            "status".to_string(),
            PropertyDefinition {
                property_type: PropertyType::Select,
                options: vec!["queued".into(), "reading".into()],
                max: None,
                many: None,
                description: None,
                default: None,
                format: None,
                currency: None,
                display: None,
                target: None,
            },
        )];
        file.views[0].aggregates = vec![Aggregate {
            function: AggregateFn::Median,
            field: Some("status".to_string()),
        }];

        let result = validate_definition("reading", file);
        assert!(
            result.diagnostics.iter().any(|diagnostic| {
                diagnostic.severity == BaseDiagnosticSeverity::Warning
                    && diagnostic.path.as_deref() == Some("views[0].aggregates[0].field")
                    && diagnostic
                        .message
                        .contains("needs a number, date, or datetime field")
            }),
            "{:?}",
            result.diagnostics
        );
    }

    #[test]
    fn aggregate_on_multi_valued_system_field_warns() {
        let mut file = base_file_with_views(["All"]);
        file.views[0].aggregates = vec![Aggregate {
            function: AggregateFn::CountUnique,
            field: Some("tags".to_string()),
        }];

        let result = validate_definition("reading", file);
        assert!(
            result.diagnostics.iter().any(|diagnostic| {
                diagnostic.severity == BaseDiagnosticSeverity::Warning
                    && diagnostic.path.as_deref() == Some("views[0].aggregates[0].field")
                    && diagnostic
                        .message
                        .contains("cannot fold the multi-valued system field")
            }),
            "{:?}",
            result.diagnostics
        );
    }

    #[test]
    fn aggregate_count_filled_on_select_property_has_no_diagnostic() {
        let mut file = base_file_with_views(["All"]);
        file.properties = vec![(
            "status".to_string(),
            PropertyDefinition {
                property_type: PropertyType::Select,
                options: vec!["queued".into(), "reading".into()],
                max: None,
                many: None,
                description: None,
                default: None,
                format: None,
                currency: None,
                display: None,
                target: None,
            },
        )];
        file.views[0].aggregates = vec![Aggregate {
            function: AggregateFn::CountFilled,
            field: Some("status".to_string()),
        }];

        let result = validate_definition("reading", file);
        assert!(
            result.diagnostics.iter().all(
                |diagnostic| diagnostic.path.as_deref() != Some("views[0].aggregates[0].field")
            ),
            "{:?}",
            result.diagnostics
        );
    }

    #[test]
    fn structured_base_preserves_property_order() {
        let file: BaseFile = serde_json::from_str(
            r#"{
                "name": "Reading",
                "properties": {
                    "status": { "type": "select", "options": ["queued", "reading"] },
                    "rating": { "type": "number" }
                },
                "views": [{ "name": "All", "layout": "table" }]
            }"#,
        )
        .unwrap();
        assert_eq!(
            file.properties
                .iter()
                .map(|(key, _)| key.as_str())
                .collect::<Vec<_>>(),
            vec!["status", "rating"]
        );
    }

    #[test]
    fn duplicate_property_keys_are_blocking_at_every_later_declaration() {
        let property = PropertyDefinition {
            property_type: PropertyType::Text,
            options: Vec::new(),
            max: None,
            many: None,
            description: None,
            default: None,
            format: None,
            currency: None,
            display: None,
            target: None,
        };
        let mut file = base_file_with_views(["All"]);
        file.properties = vec![
            ("status".to_string(), property.clone()),
            ("status".to_string(), property.clone()),
            ("rating".to_string(), property.clone()),
            ("status".to_string(), property),
        ];

        let result = validate_definition("reading", file);
        let duplicate_paths = result
            .diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.message == "duplicate property key `status`")
            .filter_map(|diagnostic| diagnostic.path.as_deref())
            .collect::<Vec<_>>();

        assert_eq!(
            duplicate_paths,
            vec!["properties[1].key", "properties[3].key"]
        );
        assert!(
            result
                .diagnostics
                .iter()
                .all(|diagnostic| { diagnostic.message != "duplicate property key `rating`" })
        );
    }

    #[test]
    fn structured_toml_base_preserves_property_order() {
        let file: BaseFile = toml::from_str(
            r#"
name = "Reading"

[properties]
status = { type = "select", options = ["queued", "reading"] }
rating = { type = "number" }

[[views]]
name = "All"
layout = "table"
"#,
        )
        .unwrap();
        assert_eq!(
            file.properties
                .iter()
                .map(|(key, _)| key.as_str())
                .collect::<Vec<_>>(),
            vec!["status", "rating"]
        );
    }

    #[test]
    fn structured_base_defaults_omitted_properties() {
        let file: BaseFile = toml::from_str("name = \"Reading\"\n").unwrap();
        assert!(file.properties.is_empty());
    }

    #[test]
    fn legacy_toml_defaults_presentation_fields_to_empty() {
        let file: BaseFile =
            toml::from_str("name = \"Reading\"\n\n[[views]]\nname = \"All\"\n").unwrap();

        assert!(file.preview.is_empty());
        assert!(file.views[0].labels.is_empty());
    }

    #[test]
    fn presentation_fields_round_trip_references_without_reordering_preview() {
        let source = r#"
name = "Reading"
preview = [
    { field = "body", label = "Excerpt" },
    { field = "title", label = "Title" },
    { field = "sys.kind", label = "Kind" },
    { field = "prop.kind", label = "Custom kind" },
    { field = "rating" },
]

[[views]]
name = "All"
labels = { body = "Excerpt", title = "Title", "sys.kind" = "Kind", "prop.kind" = "Custom kind" }
"#;

        let file: BaseFile = toml::from_str(source).unwrap();
        assert_eq!(
            file.preview
                .iter()
                .map(|definition| (definition.field.as_str(), definition.label.as_deref()))
                .collect::<Vec<_>>(),
            vec![
                ("body", Some("Excerpt")),
                ("title", Some("Title")),
                ("sys.kind", Some("Kind")),
                ("prop.kind", Some("Custom kind")),
                ("rating", None),
            ]
        );
        assert_eq!(file.views[0].labels["body"], "Excerpt");
        assert_eq!(file.views[0].labels["title"], "Title");
        assert_eq!(file.views[0].labels["sys.kind"], "Kind");
        assert_eq!(file.views[0].labels["prop.kind"], "Custom kind");

        let serialized = toml::to_string(&file).unwrap();
        let round_tripped: BaseFile = toml::from_str(&serialized).unwrap();
        assert_eq!(
            round_tripped
                .preview
                .iter()
                .map(|definition| definition.field.as_str())
                .collect::<Vec<_>>(),
            vec!["body", "title", "sys.kind", "prop.kind", "rating"]
        );
        assert!(round_tripped.preview[4].label.is_none());
        assert!(!serialized.contains("field = \"rating\", label"));
        assert_eq!(round_tripped.views[0].labels, file.views[0].labels);
    }

    #[test]
    fn empty_presentation_collections_are_omitted_on_serialization() {
        let file: BaseFile =
            toml::from_str("name = \"Reading\"\n\n[[views]]\nname = \"All\"\n").unwrap();

        let serialized = toml::to_string(&file).unwrap();
        assert!(!serialized.contains("preview"));
        assert!(!serialized.contains("labels"));
    }

    #[test]
    fn preview_fields_reject_blank_references_before_resolution() {
        let content = r#"
name = "Reading"
preview = [
    { field = "" },
    { field = "   " },
    { field = "missing" },
]
"#;

        let (_, diagnostics) = parse_base(&path("bases/reading.base.toml"), content);

        for expected_path in ["preview[0].field", "preview[1].field"] {
            assert!(diagnostics.iter().any(|diagnostic| {
                diagnostic.severity == BaseDiagnosticSeverity::Error
                    && diagnostic.path.as_deref() == Some(expected_path)
                    && diagnostic.message == "preview field must not be empty"
            }));
            assert!(!diagnostics.iter().any(|diagnostic| {
                diagnostic.severity == BaseDiagnosticSeverity::Warning
                    && diagnostic.path.as_deref() == Some(expected_path)
            }));
        }
        assert!(diagnostics.iter().any(|diagnostic| {
            diagnostic.severity == BaseDiagnosticSeverity::Warning
                && diagnostic.path.as_deref() == Some("preview[2].field")
                && diagnostic.message.contains("unavailable")
        }));
    }

    #[test]
    fn presentation_labels_reject_whitespace_only_values_at_addressed_paths() {
        let content = r#"
name = "Reading"
preview = [
    { field = "title", label = "   " },
    { field = "rating" },
]

[[views]]
name = "All"
labels = { title = "\t" }
"#;

        let (_, diagnostics) = parse_base(&path("bases/reading.base.toml"), content);

        for expected_path in ["preview[0].label", "views[0].labels.title"] {
            assert!(diagnostics.iter().any(|diagnostic| {
                diagnostic.severity == BaseDiagnosticSeverity::Error
                    && diagnostic.path.as_deref() == Some(expected_path)
            }));
        }
        assert!(
            !diagnostics
                .iter()
                .any(|diagnostic| { diagnostic.path.as_deref() == Some("preview[1].label") })
        );
    }

    #[test]
    fn duplicate_preview_canonical_identities_are_errors_at_later_rows() {
        let content = r#"
name = "Reading"
preview = [
    { field = "title", label = "Title" },
    { field = "sys.title", label = "System title" },
    { field = "prop.title", label = "Custom title" },
    { field = "body", label = "Excerpt" },
    { field = "sys.body", label = "Duplicate excerpt" },
]

[properties]
title = { type = "text" }
"#;

        let (_, diagnostics) = parse_base(&path("bases/reading.base.toml"), content);
        let duplicate_paths = diagnostics
            .iter()
            .filter(|diagnostic| {
                diagnostic.severity == BaseDiagnosticSeverity::Error
                    && diagnostic.message.contains("duplicate preview field")
            })
            .filter_map(|diagnostic| diagnostic.path.as_deref())
            .collect::<Vec<_>>();

        assert_eq!(
            duplicate_paths,
            vec!["preview[1].field", "preview[4].field"]
        );
        assert!(!duplicate_paths.contains(&"preview[2].field"));
    }

    #[test]
    fn unknown_presentation_references_are_addressed_warnings() {
        let content = r#"
name = "Reading"
preview = [
    { field = "sys.missing", label = "Unknown system" },
    { field = "prop.missing", label = "Unknown property" },
]

[[views]]
name = "All"
labels = { "sys.also_missing" = "Unknown system", missing = "Unknown property" }
"#;

        let (_, diagnostics) = parse_base(&path("bases/reading.base.toml"), content);

        for expected_path in [
            "preview[0].field",
            "preview[1].field",
            "views[0].labels.missing",
            "views[0].labels.sys.also_missing",
        ] {
            assert!(diagnostics.iter().any(|diagnostic| {
                diagnostic.severity == BaseDiagnosticSeverity::Warning
                    && diagnostic.path.as_deref() == Some(expected_path)
            }));
        }
    }

    #[test]
    fn body_is_valid_for_presentation_but_reserved_for_properties() {
        let content = r#"
name = "Reading"
preview = [{ field = "body", label = "Excerpt" }]

[properties]
body = { type = "text" }

[[views]]
name = "All"
labels = { body = "Excerpt" }
"#;

        let (_, diagnostics) = parse_base(&path("bases/reading.base.toml"), content);

        assert!(diagnostics.iter().any(|diagnostic| {
            diagnostic.severity == BaseDiagnosticSeverity::Error
                && diagnostic.path.as_deref() == Some("properties.body")
        }));
        assert!(!diagnostics.iter().any(|diagnostic| {
            diagnostic
                .path
                .as_deref()
                .is_some_and(|path| path.starts_with("preview") || path.contains(".labels."))
        }));
    }

    #[test]
    fn qualified_shadowed_system_and_property_fields_are_distinct() {
        let content = r#"
name = "Reading"
preview = [
    { field = "sys.title", label = "System title" },
    { field = "prop.title", label = "Custom title" },
]

[properties]
title = { type = "text" }

[[views]]
name = "All"
labels = { "sys.title" = "System title", "prop.title" = "Custom title" }
"#;

        let (_, diagnostics) = parse_base(&path("bases/reading.base.toml"), content);

        assert!(diagnostics.is_empty(), "{diagnostics:?}");
    }

    #[test]
    fn structured_validation_addresses_duplicate_view() {
        let file = base_file_with_views(["All", "All"]);
        let result = validate_definition("reading", file);
        assert!(result.diagnostics.iter().any(|diagnostic| {
            diagnostic.severity == BaseDiagnosticSeverity::Error
                && diagnostic.path.as_deref() == Some("views[1].name")
        }));
    }

    #[test]
    fn structured_validation_rejects_case_only_duplicate_view() {
        let file = base_file_with_views(["All", "aLL"]);
        let result = validate_definition("reading", file);
        assert!(result.diagnostics.iter().any(|diagnostic| {
            diagnostic.severity == BaseDiagnosticSeverity::Error
                && diagnostic.path.as_deref() == Some("views[1].name")
                && diagnostic.message.contains("duplicate view name")
        }));
    }

    #[test]
    fn accepted_view_names_are_ascii_case_insensitively_addressable() {
        let result = validate_definition("reading", base_file_with_views(["All", "Rated"]));
        assert!(result.diagnostics.is_empty(), "{:?}", result.diagnostics);
        assert_eq!(result.definition.view("aLL").unwrap().name, "All");
        assert_eq!(result.definition.view("RATED").unwrap().name, "Rated");
    }

    #[test]
    fn parses_spec_reading_base_verbatim() {
        let (base, diagnostics) = parse_base(&path("bases/reading.base.toml"), READING_BASE);
        assert!(diagnostics.is_empty(), "{diagnostics:?}");
        let base = base.unwrap();
        assert_eq!(base.slug, "reading");
        assert_eq!(base.file.name, "Reading Log");
        assert_eq!(base.file.properties.len(), 9);
        // Declared order preserved.
        assert_eq!(base.file.properties[0].0, "author");
        assert_eq!(base.file.properties[8].0, "themes");
        assert_eq!(
            base.property("status").unwrap().property_type,
            PropertyType::Select
        );
        assert_eq!(base.property("status").unwrap().options.len(), 4);
        assert_eq!(
            base.property("series").unwrap().property_type,
            PropertyType::Relation
        );
        assert_eq!(base.file.views.len(), 2);
        assert_eq!(base.file.views[0].name, "Continues");
        assert_eq!(base.file.views[0].sort[0].dir, SortDir::Desc);
        assert_eq!(base.file.views[1].group_by.as_deref(), Some("status"));
        assert_eq!(base.file.views[1].aggregates.len(), 2);

        let Some(Filter::All(children)) = &base.file.filter else {
            panic!("expected all-filter");
        };
        assert_eq!(children.len(), 1);
        let Filter::Cmp { field, op, value } = &children[0] else {
            panic!("expected cmp");
        };
        assert_eq!(field, "kind");
        assert_eq!(*op, Op::Eq);
        assert_eq!(value, &serde_json::json!("BOOK"));
    }

    #[test]
    fn deep_filter_array_of_tables_equals_inline_spelling() {
        let inline = r#"
name = "X"
filter = { all = [ { field = "kind", op = "eq", value = "BOOK" }, { any = [ { field = "status", op = "eq", value = "reading" }, { field = "status", op = "eq", value = "queued" } ] } ] }
"#;
        let array_of_tables = r#"
name = "X"

[[filter.all]]
field = "kind"
op = "eq"
value = "BOOK"

[[filter.all]]
  [[filter.all.any]]
  field = "status"
  op = "eq"
  value = "reading"

  [[filter.all.any]]
  field = "status"
  op = "eq"
  value = "queued"
"#;
        let (a, _) = parse_base(&path("bases/x.base.toml"), inline);
        let (b, _) = parse_base(&path("bases/x.base.toml"), array_of_tables);
        let a_json = serde_json::to_value(&a.unwrap().file.filter).unwrap();
        let b_json = serde_json::to_value(&b.unwrap().file.filter).unwrap();
        assert_eq!(a_json, b_json, "the two spellings must parse identically");
    }

    #[test]
    fn slug_comes_from_filename_stem() {
        assert_eq!(slug_from_path(&path("bases/reading.base.toml")), "reading");
        assert_eq!(
            slug_from_path(&path("bases/deep-work.base.toml")),
            "deep-work"
        );
    }

    #[test]
    fn unknown_type_token_is_a_diagnostic_but_base_still_listed() {
        let content = "name = \"X\"\n\n[properties]\nrating = { type = \"stars\" }\nauthor = { type = \"text\" }\n";
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        let base = base.expect("base must still be listed");
        assert_eq!(diagnostics.len(), 1);
        assert_eq!(diagnostics[0].slug, "x");
        assert!(diagnostics[0].message.contains("property `rating`"));
        assert_eq!(diagnostics[0].severity, BaseDiagnosticSeverity::Error);
        // The bad declaration is dropped; the good one survives.
        assert!(base.property("rating").is_none());
        assert!(base.property("author").is_some());
    }

    #[test]
    fn system_field_property_declaration_is_allowed_with_prop_escape() {
        let content = "name = \"X\"\n\n[properties]\ntitle = { type = \"text\" }\nkind = { type = \"text\" }\nencryption = { type = \"text\" }\n";
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        let base = base.expect("valid base");

        assert!(diagnostics.is_empty());
        assert!(base.property("title").is_some());
        assert!(base.property("kind").is_some());
        assert!(base.property("encryption").is_some());
    }

    #[test]
    fn contains_validation_rejects_non_text_system_and_property_fields() {
        let content = r#"
name = "Invalid contains"
[filter]
all = [
  { field = "word_count", op = "contains", value = 0 },
  { field = "rating", op = "contains", value = 1.5 },
  { field = "done", op = "contains", value = true }
]
[properties]
rating = { type = "number" }
done = { type = "bool" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let diagnostics = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .collect::<Vec<_>>();

        assert_eq!(diagnostics.len(), 3);
        assert_eq!(
            diagnostics
                .iter()
                .map(|diagnostic| diagnostic.path.as_deref())
                .collect::<Vec<_>>(),
            vec![
                Some("filter.all[0].op"),
                Some("filter.all[1].op"),
                Some("filter.all[2].op"),
            ]
        );
        assert!(diagnostics.iter().all(|diagnostic| {
            diagnostic
                .message
                .contains("op `contains` is not valid for non-text field")
        }));
    }

    #[test]
    fn links_to_validation_rejects_unsupported_field_and_value_pairs() {
        let content = r#"
name = "Invalid links"
[filter]
all = [
  { field = "author", op = "links_to", value = "Target" },
  { field = "rating", op = "links_to", value = "Target" },
  { field = "series", op = "links_to", value = 42 }
]
[properties]
author = { type = "text" }
rating = { type = "number" }
series = { type = "relation" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let diagnostics = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .collect::<Vec<_>>();

        assert_eq!(diagnostics.len(), 3);
        assert_eq!(
            diagnostics
                .iter()
                .map(|diagnostic| diagnostic.path.as_deref())
                .collect::<Vec<_>>(),
            vec![
                Some("filter.all[0].op"),
                Some("filter.all[1].op"),
                Some("filter.all[2].value"),
            ]
        );
    }

    #[test]
    fn contains_validation_accepts_text_like_and_membership_fields() {
        let content = r#"
name = "Valid contains"
[filter]
all = [
  { field = "text", op = "contains", value = "x" },
  { field = "url", op = "contains", value = "x" },
  { field = "date", op = "contains", value = "2026" },
  { field = "datetime", op = "contains", value = "2026" },
  { field = "select", op = "contains", value = "x" },
  { field = "multi", op = "contains", value = "x" },
  { field = "relation", op = "contains", value = "[[X]]" }
]
[properties]
text = { type = "text" }
url = { type = "url" }
date = { type = "date" }
datetime = { type = "datetime" }
select = { type = "select", options = ["x"] }
multi = { type = "multi_select", options = ["x"] }
relation = { type = "relation" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);

        assert!(base.is_some());
        assert!(
            diagnostics
                .iter()
                .all(|diagnostic| diagnostic.severity != BaseDiagnosticSeverity::Error)
        );
    }

    #[test]
    fn relative_date_validation_rejects_non_date_fields() {
        let content = r#"
name = "Relative dates"
[filter]
all = [
  { field = "status", op = "is_today" },
  { field = "title", op = "is_this_week" },
  { field = "count", op = "is_this_month" }
]
[properties]
status = { type = "select", options = ["reading"] }
count = { type = "number" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let errors = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .collect::<Vec<_>>();

        assert_eq!(
            errors
                .iter()
                .map(|diagnostic| diagnostic.path.as_deref())
                .collect::<Vec<_>>(),
            vec![
                Some("filter.all[0].op"),
                Some("filter.all[1].op"),
                Some("filter.all[2].op"),
            ]
        );
        assert!(errors.iter().all(|diagnostic| {
            diagnostic
                .message
                .contains("is only valid for date fields, not")
        }));
    }

    #[test]
    fn relative_date_validation_accepts_date_properties_and_timestamp_system_fields() {
        let content = r#"
name = "Relative dates"
[filter]
all = [
  { field = "started", op = "is_today" },
  { field = "started", op = "is_this_week" },
  { field = "started", op = "is_past_week" },
  { field = "started", op = "is_next_week" },
  { field = "started", op = "is_this_month" },
  { field = "created_at", op = "is_today" },
  { field = "created_at", op = "is_this_week" },
  { field = "created_at", op = "is_past_week" },
  { field = "created_at", op = "is_next_week" },
  { field = "created_at", op = "is_this_month" },
  { field = "updated_at", op = "is_today" },
  { field = "journal_date", op = "is_today" }
]
[properties]
started = { type = "datetime" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);

        assert!(base.is_some());
        assert!(diagnostics.is_empty(), "no diagnostics: {diagnostics:?}");
    }

    #[test]
    fn a_value_on_a_valueless_op_is_a_warning() {
        let content = r#"
name = "Valueless"
[filter]
all = [
  { field = "started", op = "is_today", value = "x" },
  { field = "started", op = "is_empty", value = "x" }
]
[properties]
started = { type = "date" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);

        assert!(base.is_some());
        assert_eq!(
            diagnostics
                .iter()
                .map(|diagnostic| (diagnostic.severity, diagnostic.path.as_deref()))
                .collect::<Vec<_>>(),
            vec![
                (BaseDiagnosticSeverity::Warning, Some("filter.all[0].value")),
                (BaseDiagnosticSeverity::Warning, Some("filter.all[1].value")),
            ]
        );
        assert!(
            diagnostics[0]
                .message
                .contains("op `is_today` does not accept a value")
        );
    }

    #[test]
    fn affix_validation_rejects_categorical_and_numeric_fields() {
        let content = r#"
name = "Affixes"
[filter]
all = [
  { field = "multi", op = "starts_with", value = "x" },
  { field = "select", op = "ends_with", value = "x" },
  { field = "count", op = "starts_with", value = "1" },
  { field = "started", op = "starts_with", value = "2026" },
  { field = "tags", op = "starts_with", value = "x" },
  { field = "aliases", op = "ends_with", value = "x" }
]
[properties]
multi = { type = "multi_select", options = ["x"] }
select = { type = "select", options = ["x"] }
count = { type = "number" }
started = { type = "date" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let errors = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .collect::<Vec<_>>();

        assert_eq!(
            errors
                .iter()
                .map(|diagnostic| diagnostic.path.as_deref())
                .collect::<Vec<_>>(),
            vec![
                Some("filter.all[0].op"),
                Some("filter.all[1].op"),
                Some("filter.all[2].op"),
                Some("filter.all[3].op"),
                Some("filter.all[4].op"),
                Some("filter.all[5].op"),
            ]
        );
        assert!(errors.iter().all(|diagnostic| {
            diagnostic
                .message
                .contains("is only valid for text fields, not")
        }));
    }

    #[test]
    fn affix_and_not_contains_validation_accept_their_supported_fields() {
        let content = r#"
name = "Affixes"
[filter]
all = [
  { field = "text", op = "starts_with", value = "x" },
  { field = "url", op = "ends_with", value = "x" },
  { field = "title", op = "starts_with", value = "x" },
  { field = "path", op = "ends_with", value = ".md" },
  { field = "text", op = "not_contains", value = "x" },
  { field = "select", op = "not_contains", value = "x" },
  { field = "multi", op = "not_contains", value = "x" },
  { field = "tags", op = "not_contains", value = "x" }
]
[properties]
text = { type = "text" }
url = { type = "url" }
select = { type = "select", options = ["x"] }
multi = { type = "multi_select", options = ["x"] }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);

        assert!(base.is_some());
        assert!(diagnostics.is_empty(), "no diagnostics: {diagnostics:?}");
    }

    #[test]
    fn not_contains_validation_rejects_non_text_fields() {
        let content = r#"
name = "Not contains"
[filter]
all = [
  { field = "count", op = "not_contains", value = "1" },
  { field = "done", op = "not_contains", value = "true" }
]
[properties]
count = { type = "number" }
done = { type = "bool" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let errors = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .collect::<Vec<_>>();

        assert_eq!(
            errors
                .iter()
                .map(|diagnostic| diagnostic.path.as_deref())
                .collect::<Vec<_>>(),
            vec![Some("filter.all[0].op"), Some("filter.all[1].op")]
        );
        assert!(errors.iter().all(|diagnostic| {
            diagnostic
                .message
                .contains("op `not_contains` is not valid for non-text field")
        }));
    }

    #[test]
    fn links_to_validation_rejects_non_relation_properties() {
        let content = r#"
name = "Invalid links"
[filter]
all = [
  { field = "author", op = "links_to", value = "Target" },
  { field = "rating", op = "links_to", value = "Target" }
]
[properties]
author = { type = "text" }
rating = { type = "number" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let diagnostics = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .collect::<Vec<_>>();

        assert_eq!(diagnostics.len(), 2);
        assert_eq!(
            diagnostics
                .iter()
                .map(|diagnostic| diagnostic.path.as_deref())
                .collect::<Vec<_>>(),
            vec![Some("filter.all[0].op"), Some("filter.all[1].op")]
        );
    }

    #[test]
    fn ordering_op_against_select_is_a_diagnostic() {
        let content = r#"
name = "X"

[filter]
field = "status"
op = "gt"
value = "reading"

[properties]
status = { type = "select", options = ["queued", "reading"] }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let diagnostic = diagnostics
            .iter()
            .find(|diagnostic| diagnostic.message.contains("cannot order"))
            .unwrap();
        assert_eq!(diagnostic.severity, BaseDiagnosticSeverity::Warning);
        assert_eq!(diagnostic.path.as_deref(), Some("filter.op"));
    }

    #[test]
    fn duplicate_view_names_are_a_diagnostic() {
        let content = "name = \"X\"\n\n[[views]]\nname = \"V\"\n\n[[views]]\nname = \"V\"\n";
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let diagnostic = diagnostics
            .iter()
            .find(|diagnostic| diagnostic.message.contains("duplicate view name"))
            .unwrap();
        assert_eq!(diagnostic.severity, BaseDiagnosticSeverity::Error);
        assert_eq!(diagnostic.path.as_deref(), Some("views[1].name"));
    }

    #[test]
    fn non_scalar_saved_view_sorts_are_blocking_diagnostics() {
        let content = r#"
name = "X"

[properties]
themes = { type = "multi_select" }
series = { type = "relation" }
status = { type = "select" }

[[views]]
name = "All"
sort = [
    { field = "tags" },
    { field = "sys.aliases" },
    { field = "encryption" },
    { field = "themes" },
    { field = "prop.series" },
    { field = "status" },
    { field = "title" },
]
"#;
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        let error_paths = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .filter_map(|diagnostic| diagnostic.path.as_deref())
            .collect::<Vec<_>>();
        assert_eq!(
            error_paths,
            vec![
                "views[0].sort[0].field",
                "views[0].sort[1].field",
                "views[0].sort[2].field",
                "views[0].sort[3].field",
                "views[0].sort[4].field",
            ]
        );
    }

    #[test]
    fn unknown_explicit_system_saved_view_sort_is_an_error() {
        let content =
            "name = \"X\"\n\n[[views]]\nname = \"All\"\nsort = [{ field = \"sys.missing\" }]\n";
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        let diagnostic = diagnostics
            .iter()
            .find(|diagnostic| diagnostic.message.contains("unknown system field"))
            .unwrap();
        assert_eq!(diagnostic.severity, BaseDiagnosticSeverity::Error);
        assert_eq!(diagnostic.path.as_deref(), Some("views[0].sort[0].field"));
    }

    #[test]
    fn broken_toml_yields_file_level_diagnostic_only() {
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), "name = = nope");
        assert!(base.is_none());
        assert_eq!(diagnostics.len(), 1);
        assert!(diagnostics[0].message.contains("invalid base file"));
        assert_eq!(diagnostics[0].severity, BaseDiagnosticSeverity::Error);
        assert_eq!(diagnostics[0].path, None);
    }

    #[test]
    fn undeclared_filter_field_is_a_warning_not_fatal() {
        let content = r#"
name = "X"

[filter]
field = "mystery"
op = "eq"
value = "y"
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        assert!(base.is_some());
        let diagnostic = diagnostics
            .iter()
            .find(|diagnostic| diagnostic.message.contains("not declared"))
            .unwrap();
        assert_eq!(diagnostic.severity, BaseDiagnosticSeverity::Warning);
        assert_eq!(diagnostic.path.as_deref(), Some("filter.field"));
    }

    #[test]
    fn prop_escape_skips_system_resolution() {
        // `prop.kind` refers to the vault property, not the system field —
        // undeclared here, so it warns rather than silently binding to system.
        let content = r#"
name = "X"

[filter]
field = "prop.kind"
op = "eq"
value = "work"
"#;
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        let diagnostic = diagnostics
            .iter()
            .find(|diagnostic| diagnostic.message.contains("`kind` is not declared"))
            .unwrap();
        assert_eq!(diagnostic.severity, BaseDiagnosticSeverity::Warning);
        assert_eq!(diagnostic.path.as_deref(), Some("filter.field"));

        // Bare `kind` binds to the system field: no warning.
        let bare = r#"
name = "X"

[filter]
field = "kind"
op = "eq"
value = "BOOK"
"#;
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), bare);
        assert!(diagnostics.is_empty(), "{diagnostics:?}");
    }
    #[test]
    fn saved_definition_rejects_contains_for_bare_and_explicit_non_text_property() {
        let content = r#"
name = "Invalid contains aliases"
[filter]
all = [
  { field = "rating", op = "contains", value = 4 },
  { field = "prop.rating", op = "contains", value = 4 }
]
[properties]
rating = { type = "number" }
"#;
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        let errors = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .collect::<Vec<_>>();

        assert_eq!(errors.len(), 2, "{errors:?}");
        assert_eq!(errors[0].path.as_deref(), Some("filter.all[0].op"));
        assert_eq!(errors[1].path.as_deref(), Some("filter.all[1].op"));
        assert_eq!(
            errors[0].message,
            "filter: op `contains` is not valid for non-text field `rating`"
        );
        assert_eq!(
            errors[1].message,
            "filter: op `contains` is not valid for non-text field `prop.rating`"
        );
    }
    #[test]
    fn body_is_reserved_against_property_declarations() {
        let content = r#"
name = "X"

[properties]
body = { type = "text" }
"#;
        let (base, diagnostics) = parse_base(&path("bases/x.base.toml"), content);

        assert!(base.is_some());
        assert!(diagnostics.iter().any(|diagnostic| {
            diagnostic.severity == BaseDiagnosticSeverity::Error
                && diagnostic.path.as_deref() == Some("properties.body")
                && diagnostic.message == "property name `body` is reserved"
        }));
    }

    #[test]
    fn body_column_may_appear_once_in_each_view() {
        let content = r#"
name = "X"

[[views]]
name = "First"
columns = ["title", "body"]

[[views]]
name = "Second"
columns = ["body", "updated_at"]
"#;
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), content);

        assert!(
            diagnostics.is_empty(),
            "one body column per view is valid: {diagnostics:?}"
        );
    }

    #[test]
    fn duplicate_body_columns_in_one_view_are_a_diagnostic() {
        let content = r#"
name = "X"

[[views]]
name = "All"
columns = ["body", "title", "body"]
"#;
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), content);

        assert!(diagnostics.iter().any(|diagnostic| {
            diagnostic.severity == BaseDiagnosticSeverity::Error
                && diagnostic.path.as_deref() == Some("views[0].columns[2]")
                && diagnostic.message == "duplicate `body` column in view `All`"
        }));
    }

    #[test]
    fn noncanonical_body_column_aliases_are_blocking_diagnostics() {
        for alias in ["sys.body", "prop.body"] {
            let content = format!(
                r#"
name = "X"

[[views]]
name = "All"
columns = ["{alias}"]
"#
            );
            let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), &content);

            assert!(diagnostics.iter().any(|diagnostic| {
                diagnostic.severity == BaseDiagnosticSeverity::Error
                    && diagnostic.path.as_deref() == Some("views[0].columns[0]")
                    && diagnostic.message
                        == format!("noncanonical body column `{alias}`; use `body`")
            }));
        }
    }

    #[test]
    fn body_aliases_participate_in_duplicate_detection() {
        let content = r#"
name = "X"

[[views]]
name = "All"
columns = ["body", "sys.body", "prop.body"]
"#;
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        let duplicate_paths = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.message == "duplicate `body` column in view `All`")
            .filter_map(|diagnostic| diagnostic.path.as_deref())
            .collect::<Vec<_>>();

        assert_eq!(
            duplicate_paths,
            vec!["views[0].columns[1]", "views[0].columns[2]"]
        );
    }

    #[test]
    fn body_is_rejected_as_a_saved_view_query_capability() {
        let content = r#"
name = "X"

[filter]
field = "body"
op = "contains"
value = "secret"

[[views]]
name = "All"
filter = { field = "body", op = "contains", value = "secret" }
sort = [{ field = "body" }]
group_by = "body"
aggregates = [{ fn = "count", field = "body" }]
columns = ["body"]
"#;
        let (_, diagnostics) = parse_base(&path("bases/x.base.toml"), content);
        let paths = diagnostics
            .iter()
            .filter(|diagnostic| diagnostic.severity == BaseDiagnosticSeverity::Error)
            .filter_map(|diagnostic| diagnostic.path.as_deref())
            .collect::<Vec<_>>();

        assert_eq!(
            paths,
            vec![
                "filter.field",
                "views[0].filter.field",
                "views[0].sort[0].field",
                "views[0].group_by",
                "views[0].aggregates[0].field",
            ]
        );
    }

    #[test]
    fn relative_date_windows_anchor_on_today() {
        use chrono::NaiveDate;
        let today = NaiveDate::from_ymd_opt(2026, 8, 28).unwrap(); // a Friday
        let d = |y, m, d| NaiveDate::from_ymd_opt(y, m, d).unwrap();
        assert_eq!(
            relative_date_window(Op::IsToday, today),
            Some((d(2026, 8, 28), d(2026, 8, 29)))
        );
        assert_eq!(
            relative_date_window(Op::IsThisWeek, today),
            Some((d(2026, 8, 24), d(2026, 8, 31)))
        );
        assert_eq!(
            relative_date_window(Op::IsPastWeek, today),
            Some((d(2026, 8, 21), d(2026, 8, 29)))
        );
        assert_eq!(
            relative_date_window(Op::IsNextWeek, today),
            Some((d(2026, 8, 29), d(2026, 9, 5)))
        );
        assert_eq!(
            relative_date_window(Op::IsThisMonth, today),
            Some((d(2026, 8, 1), d(2026, 9, 1)))
        );
        // December rolls into the next year.
        let dec = d(2026, 12, 15);
        assert_eq!(
            relative_date_window(Op::IsThisMonth, dec),
            Some((d(2026, 12, 1), d(2027, 1, 1)))
        );
        // A Monday is the start of its own week.
        assert_eq!(
            relative_date_window(Op::IsThisWeek, d(2026, 8, 24)),
            Some((d(2026, 8, 24), d(2026, 8, 31)))
        );
        assert_eq!(relative_date_window(Op::Eq, today), None);
        assert_eq!(date_face("2026-08-28"), Some(d(2026, 8, 28)));
        assert_eq!(date_face("2026-08-28T23:59:00+05:00"), Some(d(2026, 8, 28)));
        assert_eq!(date_face("reading"), None);
        assert_eq!(date_face("2026-08"), None);
    }

    #[test]
    fn native_toml_date_filter_operands_load_as_iso_strings() {
        // A date property is spelled as an unquoted TOML date in frontmatter,
        // so a filter operand may be spelled the same way.
        let content = r#"
name = "Reading"
filter = { all = [
    { field = "due", op = "lt", value = 2026-08-09 },
    { field = "due", op = "in", value = [2026-08-01, "2026-08-02"] },
    { not = { field = "seen", op = "gte", value = 2026-08-09T12:30:00Z } },
] }

[properties]
due = { type = "date" }
seen = { type = "datetime" }

[[views]]
name = "Late"
filter = { field = "due", op = "eq", value = 2026-08-10 }
color_rules = [{ color = "sepia", filter = { field = "due", op = "gt", value = 2026-08-11 } }]
"#;
        let (base, diagnostics) = parse_base(&path("bases/reading.base.toml"), content);
        assert!(diagnostics.is_empty(), "{diagnostics:?}");
        let file = base.unwrap().file;

        assert_eq!(
            serde_json::to_value(&file.filter).unwrap(),
            serde_json::json!({ "all": [
                { "field": "due", "op": "lt", "value": "2026-08-09" },
                { "field": "due", "op": "in", "value": ["2026-08-01", "2026-08-02"] },
                { "not": { "field": "seen", "op": "gte", "value": "2026-08-09T12:30:00Z" } },
            ] })
        );
        assert_eq!(
            serde_json::to_value(&file.views[0].filter).unwrap(),
            serde_json::json!({ "field": "due", "op": "eq", "value": "2026-08-10" })
        );
        assert_eq!(
            serde_json::to_value(&file.views[0].color_rules[0].filter).unwrap(),
            serde_json::json!({ "field": "due", "op": "gt", "value": "2026-08-11" })
        );
        // The JSON form (the query endpoint) is unchanged.
        let from_json: Filter = serde_json::from_value(
            serde_json::json!({ "field": "due", "op": "lt", "value": "2026-08-09" }),
        )
        .unwrap();
        assert_eq!(
            serde_json::to_value(&from_json).unwrap(),
            serde_json::json!({ "field": "due", "op": "lt", "value": "2026-08-09" })
        );
    }
}
