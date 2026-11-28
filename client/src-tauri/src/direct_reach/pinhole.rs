//! An IPv6 firewall pinhole on the home router (UPnP IGDv2 `WANIPv6FirewallControl`).
//!
//! Routers in secure mode only open a pinhole for the address that asks, so the request is sent from
//! the hosting address itself. igd-next finds the router but cannot pick a source address, so the
//! three SOAP calls are sent here.

use std::net::{Ipv6Addr, SocketAddr, SocketAddrV6};
use std::time::Duration;

use igd_next::aio::tokio::search_ipv6_firewall_gateway;
use igd_next::SearchOptions;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpSocket;
use tokio::time::timeout;

use super::addresses::Ipv6Host;

/// How long the router search waits for an answer; routers that answer do so within a second or two.
const SEARCH_WITHIN: Duration = Duration::from_secs(4);

/// How long one SOAP call may take end to end.
const CALL_WITHIN: Duration = Duration::from_secs(5);

/// Largest router reply read; real replies are well under 2 KB.
const MAX_REPLY_BYTES: u64 = 64 * 1024;

/// The longest lease the service allows (`WANIPv6FirewallControl` caps it at a day).
const MAX_LEASE_SECONDS: u64 = 86_400;

/// The service's namespace, used in the SOAP action header and body.
const SERVICE: &str = "urn:schemas-upnp-org:service:WANIPv6FirewallControl:1";

/// IANA protocol number for TCP, as the service expects.
const TCP: u8 = 6;

/// An open pinhole letting any remote host reach TCP `port` on `source`.
#[derive(Debug, Clone)]
pub struct Pinhole {
    router: Router,
    source: Ipv6Addr,
    id: u16,
}

impl Pinhole {
    /// Extends the lease by `lease`.
    ///
    /// # Errors
    /// When the router refuses or does not answer.
    pub async fn renew(&self, lease: Duration) -> Result<(), String> {
        let body = format!("<UniqueID>{}</UniqueID><LeaseTime>{}</LeaseTime>", self.id, lease_seconds(lease));
        self.router.call(self.source, "UpdatePinhole", &body).await.map(drop)
    }

    /// Closes the pinhole; a failure is left for the lease to end.
    pub async fn remove(&self) {
        let _ = self.router.call(self.source, "DeletePinhole", &format!("<UniqueID>{}</UniqueID>", self.id)).await;
    }
}

/// The router's firewall service: where it listens and the control path.
#[derive(Debug, Clone)]
struct Router {
    address: SocketAddr,
    control_path: String,
}

impl Router {
    /// Sends one SOAP `action` from `source` and returns the reply body.
    async fn call(&self, source: Ipv6Addr, action: &str, arguments: &str) -> Result<String, String> {
        let envelope = format!(
            "<?xml version=\"1.0\"?><s:Envelope xmlns:s=\"http://schemas.xmlsoap.org/soap/envelope/\" \
             s:encodingStyle=\"http://schemas.xmlsoap.org/soap/encoding/\"><s:Body>\
             <u:{action} xmlns:u=\"{SERVICE}\">{arguments}</u:{action}></s:Body></s:Envelope>"
        );
        let request = format!(
            "POST {path} HTTP/1.1\r\nHost: {host}\r\nContent-Type: text/xml; charset=\"utf-8\"\r\n\
             SOAPAction: \"{SERVICE}#{action}\"\r\nContent-Length: {length}\r\nConnection: close\r\n\r\n{envelope}",
            path = self.control_path,
            host = host_header(self.address),
            length = envelope.len(),
        );
        let reply = timeout(CALL_WITHIN, exchange(source, self.address, request.as_bytes()))
            .await
            .map_err(|_| "The router did not answer.".to_owned())??;
        let text = String::from_utf8_lossy(&reply).into_owned();
        let (head, body) = text.split_once("\r\n\r\n").unwrap_or((text.as_str(), ""));
        if head.starts_with("HTTP/1.1 200") || head.starts_with("HTTP/1.0 200") {
            return Ok(body.to_owned());
        }
        let reason = tag(body, "errorDescription").unwrap_or("no reason given");
        Err(format!("The router refused ({reason})."))
    }
}

/// Opens TCP `port` on `host` to every remote host for `lease`.
///
/// # Errors
/// When no router offers the firewall service, or when it refuses.
pub async fn open(host: Ipv6Host, port: u16, lease: Duration) -> Result<Pinhole, String> {
    let mut options = SearchOptions::ipv6(host.scope());
    options.timeout = Some(SEARCH_WITHIN);
    let found = search_ipv6_firewall_gateway(options)
        .await
        .map_err(|_| "The router does not offer IPv6 firewall control over UPnP.".to_owned())?;
    let router = Router { address: found.addr, control_path: control_path(&found.control_url) };
    let arguments = format!(
        "<RemoteHost></RemoteHost><RemotePort>0</RemotePort><InternalClient>{client}</InternalClient>\
         <InternalPort>{port}</InternalPort><Protocol>{TCP}</Protocol><LeaseTime>{lease}</LeaseTime>",
        client = host.address(),
        lease = lease_seconds(lease),
    );
    let reply = router.call(host.address(), "AddPinhole", &arguments).await?;
    let id = tag(&reply, "UniqueID")
        .and_then(|text| text.trim().parse().ok())
        .ok_or("The router opened no pinhole.")?;
    Ok(Pinhole { router, source: host.address(), id })
}

/// Connects from `source` to `router`, sends `request`, and reads the whole reply.
async fn exchange(source: Ipv6Addr, router: SocketAddr, request: &[u8]) -> Result<Vec<u8>, String> {
    let socket = TcpSocket::new_v6().map_err(|error| format!("Could not open a socket: {error}"))?;
    socket
        .bind(SocketAddr::V6(SocketAddrV6::new(source, 0, 0, 0)))
        .map_err(|error| format!("Could not use address {source}: {error}"))?;
    let mut stream = socket.connect(router).await.map_err(|error| format!("Could not reach the router: {error}"))?;
    stream.write_all(request).await.map_err(|error| format!("Could not ask the router: {error}"))?;
    let mut reply = Vec::new();
    stream
        .take(MAX_REPLY_BYTES)
        .read_to_end(&mut reply)
        .await
        .map_err(|error| format!("Could not read the router's reply: {error}"))?;
    Ok(reply)
}

/// The path part of a control URL, which routers give as a path or a full URL.
fn control_path(control_url: &str) -> String {
    match control_url.split_once("://") {
        Some((_, rest)) => rest.find('/').map_or_else(|| "/".to_owned(), |slash| rest[slash..].to_owned()),
        None if control_url.starts_with('/') => control_url.to_owned(),
        None => format!("/{control_url}"),
    }
}

/// The `Host` header value for `address`, without an IPv6 zone id.
fn host_header(address: SocketAddr) -> String {
    match address {
        SocketAddr::V4(v4) => v4.to_string(),
        SocketAddr::V6(v6) => format!("[{}]:{}", v6.ip(), v6.port()),
    }
}

/// A lease in whole seconds, clamped to what the service accepts.
fn lease_seconds(lease: Duration) -> u64 {
    lease.as_secs().clamp(1, MAX_LEASE_SECONDS)
}

/// The text inside the first `<name>…</name>` in `xml`, ignoring any namespace prefix on the tag.
fn tag<'a>(xml: &'a str, name: &str) -> Option<&'a str> {
    let open = format!("{name}>");
    let start = xml.find(&open)? + open.len();
    let end = xml[start..].find("</")? + start;
    Some(&xml[start..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn control_path_accepts_paths_and_full_urls() {
        assert_eq!(control_path("/ctl/IP6FCtl"), "/ctl/IP6FCtl");
        assert_eq!(control_path("ctl/IP6FCtl"), "/ctl/IP6FCtl");
        assert_eq!(control_path("http://[fe80::1]:5000/ctl/IP6FCtl"), "/ctl/IP6FCtl");
    }

    #[test]
    fn tag_reads_values_and_error_descriptions() {
        let reply = "<u:AddPinholeResponse xmlns:u=\"x\"><UniqueID>7</UniqueID></u:AddPinholeResponse>";
        assert_eq!(tag(reply, "UniqueID"), Some("7"));
        assert_eq!(tag("<errorDescription>Action not authorized</errorDescription>", "errorDescription"), Some("Action not authorized"));
        assert_eq!(tag("<x/>", "UniqueID"), None);
    }

    #[test]
    fn host_header_drops_the_zone_id() {
        let scoped = SocketAddr::V6(SocketAddrV6::new("fe80::1".parse().unwrap(), 43937, 0, 13));
        assert_eq!(host_header(scoped), "[fe80::1]:43937");
    }
}
