use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine};
use iroh::endpoint::{RecvStream, SendStream};
use p256::ecdsa::{signature::Verifier, Signature, VerifyingKey};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};

pub const LINK: &[u8] = b"alter/1";
pub const PAIR: &[u8] = b"alter/pair/1";
pub const FROM_PHONE: usize = 256 * 1024;
pub const FROM_MAC: usize = 2 * 1024 * 1024;
const SPKI: [u8; 26] = [0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00];

pub fn b64(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

pub fn unb64(text: &str) -> Option<Vec<u8>> {
    URL_SAFE_NO_PAD.decode(text).ok()
}

pub fn exact<const N: usize>(value: &Value) -> Option<[u8; N]> {
    unb64(value.as_str()?)?.try_into().ok()
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|byte| format!("{byte:02x}")).collect()
}

pub fn sha(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

pub fn random<const N: usize>() -> Result<[u8; N], String> {
    use std::io::Read;
    let mut bytes = [0; N];
    std::fs::File::open("/dev/urandom").and_then(|mut file| file.read_exact(&mut bytes)).map_err(|e| e.to_string())?;
    Ok(bytes)
}

pub fn same(a: &[u8], b: &[u8]) -> bool {
    a.len() == b.len() && a.iter().zip(b).fold(0, |all, (a, b)| all | (a ^ b)) == 0
}

pub fn transcript(mac: &[u8], phone: &[u8], sign: &[u8], secret: &[u8], mac_random: &[u8], phone_random: &[u8]) -> [u8; 32] {
    let mut hash = Sha256::new();
    for part in [PAIR, mac, phone, sign, secret, mac_random, phone_random] {
        hash.update((part.len() as u32).to_be_bytes());
        hash.update(part);
    }
    hash.finalize().into()
}

pub fn number(transcript: &[u8; 32]) -> String {
    let mut first = [0; 8];
    first.copy_from_slice(&transcript[..8]);
    format!("{:06}", u64::from_be_bytes(first) % 1_000_000)
}

pub fn signed(mac: &str, phone: &str, body: &str) -> String {
    format!("alter/1\n{mac}\n{phone}\n{body}")
}

fn sign_key(spki: &[u8]) -> Option<VerifyingKey> {
    let point = spki.strip_prefix(&SPKI).filter(|point| point.len() == 65)?;
    VerifyingKey::from_sec1_bytes(point).ok()
}

pub fn is_sign_key(spki: &[u8]) -> bool {
    sign_key(spki).is_some()
}

pub fn verify(spki: &[u8], message: &[u8], sig: &str) -> bool {
    let sig = unb64(sig).and_then(|der| Signature::from_der(&der).ok());
    sign_key(spki).zip(sig).is_some_and(|(key, sig)| key.verify(message, &sig).is_ok())
}

pub fn frame(value: &Value) -> Vec<u8> {
    let text = value.to_string();
    let mut out = Vec::with_capacity(text.len() + 4);
    out.extend((text.len() as u32).to_be_bytes());
    out.extend(text.as_bytes());
    out
}

pub async fn write(send: &mut SendStream, value: &Value) -> Result<(), String> {
    send.write_all(&frame(value)).await.map_err(|e| e.to_string())
}

pub async fn read(recv: &mut RecvStream, most: usize, alive: impl Fn()) -> Result<Value, &'static str> {
    let mut head = [0; 4];
    recv.read_exact(&mut head).await.map_err(|_| "lost")?;
    alive();
    let long = u32::from_be_bytes(head) as usize;
    if long > most {
        return Err("too_big");
    }
    let mut bytes = vec![0; long];
    let mut at = 0;
    while at < long {
        match recv.read(&mut bytes[at..]).await {
            Ok(Some(more)) => at += more,
            _ => return Err("lost"),
        }
        alive();
    }
    serde_json::from_slice(&bytes).map_err(|_| "bad_request")
}

pub fn only(value: &Value, names: &[&str]) -> bool {
    value.as_object().is_some_and(|fields| fields.keys().all(|name| names.contains(&name.as_str())))
}

pub fn say(code: &str) -> &'static str {
    match code {
        "bad_request" => "This request is not valid.",
        "hello_first" => "Say hello first.",
        "versions" => "Alter on your Mac and the app on your phone do not fit together. Update both.",
        "too_big" => "This message is too long.",
        "sign" => "Your phone did not confirm this. Try again.",
        "nonce" => "This belongs to an earlier connection. Try again.",
        "again" => "This was already sent.",
        "starting" => "Alter is still starting. Try again in a moment.",
        "busy" => "Alter is busy. Try again in a moment.",
        "no_answer" => "Alter did not answer in time. Try again.",
        "unknown_chat" => "This chat is not in Alter any more.",
        "gone" => "Already answered.",
        "changed" => "This step changed. Read it again.",
        "used" => "This code was already used. Show a new code on your Mac.",
        "wrong_number" => "The number did not match. Show a new code on your Mac and scan it.",
        "cancelled" => "This was cancelled on your Mac.",
        "expired" => "The time ran out. Show a new code on your Mac.",
        _ => "Alter could not do this. Try again.",
    }
}

pub fn refuse(code: &str) -> Value {
    json!({ "error": say(code), "code": code })
}
