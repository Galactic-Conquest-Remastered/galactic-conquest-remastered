//! The Galactic Conquest server shell around the pure rules: storage, the campaign actor, HTTP and
//! WebSocket transport, host login, TLS, and Kyber battle hosting.

pub mod actor;
pub mod address;
pub mod auth;
pub mod battle;
pub mod chat;
pub mod clock;
pub mod config;
pub mod content;
pub mod http;
pub mod ids;
pub mod inbox;
pub mod ingest;
pub mod link;
pub mod listen;
pub mod saves;
pub mod seats;
pub mod server;
pub mod store;
pub mod tls;
pub mod version;
