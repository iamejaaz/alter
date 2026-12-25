use serde::{Deserialize, Deserializer, Serialize, Serializer};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Hash)]
pub struct Profile(u32);

impl Profile {
    pub fn own(self) -> bool {
        self.0 > 0
    }

    pub fn folder(self, agent: &str) -> std::path::PathBuf {
        let number = if self.0 > 1 { format!("-{}", self.0) } else { String::new() };
        crate::data_dir().join(format!("{agent}-profile{number}"))
    }
}

impl From<bool> for Profile {
    fn from(own: bool) -> Self {
        Profile(own.into())
    }
}

impl Serialize for Profile {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        match self.0 {
            0 | 1 => serializer.serialize_bool(self.own()),
            number => serializer.serialize_u32(number),
        }
    }
}

impl<'de> Deserialize<'de> for Profile {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        #[derive(Deserialize)]
        #[serde(untagged)]
        enum Saved {
            Own(bool),
            Number(u32),
        }
        Saved::deserialize(deserializer).map(|saved| match saved {
            Saved::Own(own) => own.into(),
            Saved::Number(number) => Profile(number),
        })
    }
}

pub fn folders(agent: &str) -> Vec<std::path::PathBuf> {
    let prefix = format!("{agent}-profile");
    let mut found: Vec<_> = std::fs::read_dir(crate::data_dir())
        .into_iter()
        .flatten()
        .flatten()
        .filter(|entry| {
            entry.file_name().to_str().and_then(|name| name.strip_prefix(&prefix)).is_some_and(|rest| {
                rest.is_empty() || rest.strip_prefix('-').is_some_and(|number| number.parse::<u32>().is_ok())
            })
        })
        .map(|entry| entry.path())
        .collect();
    found.sort();
    found
}

#[test]
fn saved_profiles_keep_their_folder_and_new_ones_get_their_own() {
    let read = |text: &str| serde_json::from_str::<Profile>(text).unwrap();
    assert_eq!(read("false"), Profile::default());
    assert!(!read("0").own());
    assert_eq!(read("true"), read("1"));
    assert!(read("true").folder("claude").ends_with("claude-profile"));
    assert!(read("2").folder("claude").ends_with("claude-profile-2"));
    assert!(read("3").folder("codex").ends_with("codex-profile-3"));
    for text in ["false", "true", "2"] {
        assert_eq!(serde_json::to_string(&read(text)).unwrap(), text);
    }
    assert!(serde_json::from_str::<Profile>("\"../x\"").is_err());
    assert!(serde_json::from_str::<Profile>("-1").is_err());
}
