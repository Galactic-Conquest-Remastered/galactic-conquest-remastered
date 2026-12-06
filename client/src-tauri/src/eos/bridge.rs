//! Async ends of tunnel streams: pumps bytes between a socket and the router's channels.

use std::net::{Ipv4Addr, SocketAddr, SocketAddrV4};

use sha2::{Digest, Sha256};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt, DuplexStream};
use tokio::net::TcpSocket;

use super::frame::MAX_PAYLOAD;
use super::router::{Inbound, Outbound, StreamEnds};

/// Buffer of the in-memory pipe a dialed stream hands to the pin proxy.
const PIPE_BYTES: usize = 64 * 1024;

/// Copies `io` to the peer and the peer to `io` until both directions finish or either resets.
pub async fn pump<S: AsyncRead + AsyncWrite + Unpin>(io: S, ends: StreamEnds) {
    let StreamEnds { to_peer, mut from_peer } = ends;
    let (mut reader, mut writer) = tokio::io::split(io);
    let upload = async move {
        let mut buffer = vec![0u8; MAX_PAYLOAD];
        loop {
            let message = match reader.read(&mut buffer).await {
                Ok(0) => Outbound::Finish,
                Ok(read) => Outbound::Data(buffer[..read].to_vec()),
                Err(_) => Outbound::Reset,
            };
            let last = !matches!(message, Outbound::Data(_));
            if to_peer.send(message).await.is_err() || last {
                return;
            }
        }
    };
    let download = async move {
        while let Some(message) = from_peer.recv().await {
            match message {
                Inbound::Data(bytes) => {
                    if writer.write_all(&bytes).await.is_err() {
                        return true;
                    }
                }
                Inbound::Finish => {
                    let _ = writer.shutdown().await;
                    return false;
                }
                Inbound::Reset => return true,
            }
        }
        true
    };
    tokio::pin!(upload, download);
    let (mut uploaded, mut downloaded) = (false, false);
    while !(uploaded && downloaded) {
        tokio::select! {
            () = &mut upload, if !uploaded => uploaded = true,
            reset = &mut download, if !downloaded => {
                downloaded = true;
                if reset {
                    return;
                }
            }
        }
    }
}

/// A dialed stream as an in-memory socket; a task pumps the other end.
pub fn pipe(ends: StreamEnds) -> DuplexStream {
    let (local, remote) = tokio::io::duplex(PIPE_BYTES);
    tokio::spawn(pump(remote, ends));
    local
}

/// Connects an accepted stream to gc-master on `port`, from the peer's own loopback address.
pub async fn serve_host(ends: StreamEnds, port: u16, peer: String) {
    match connect_from(peer_loopback(&peer), port).await {
        Ok(stream) => pump(stream, ends).await,
        Err(error) => {
            crate::app_log::warn("eos", &format!("could not reach the local campaign server on port {port}: {error}"));
            let _ = ends.to_peer.send(Outbound::Reset).await;
        }
    }
}

/// Dials loopback `port` from `source`, falling back to the default source when it cannot bind.
async fn connect_from(source: Ipv4Addr, port: u16) -> std::io::Result<tokio::net::TcpStream> {
    let target = SocketAddr::V4(SocketAddrV4::new(Ipv4Addr::LOCALHOST, port));
    let socket = TcpSocket::new_v4()?;
    if socket.bind(SocketAddr::V4(SocketAddrV4::new(source, 0))).is_err() {
        return TcpSocket::new_v4()?.connect(target).await;
    }
    socket.connect(target).await
}

/// A loopback address unique to `peer`, so gc-master's per-address limits count each player apart.
pub fn peer_loopback(peer: &str) -> Ipv4Addr {
    let digest = Sha256::digest(peer.as_bytes());
    let second = digest[0].max(1);
    let last = digest[2].clamp(2, 254);
    Ipv4Addr::new(127, second, digest[1], last)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::eos::router::{Received, Router, Sent};
    use tokio::net::TcpListener;

    /// Moves every pending packet between two routers until neither has anything left to send.
    fn shuttle(host: &mut Router, dialer: &mut Router, accepted: &mut Vec<tokio::task::JoinHandle<()>>, port: u16) {
        for _ in 0..64 {
            let mut to_host = Vec::new();
            dialer.flush(|_, packet| {
                to_host.push(packet.to_vec());
                Sent::Queued
            });
            let mut to_dialer = Vec::new();
            host.flush(|_, packet| {
                to_dialer.push(packet.to_vec());
                Sent::Queued
            });
            if to_host.is_empty() && to_dialer.is_empty() {
                return;
            }
            for packet in to_host {
                let Received { accepted: ends, reply } = host.receive("dialer", &packet);
                if let Some(ends) = ends {
                    accepted.push(tokio::spawn(serve_host(ends, port, "dialer".into())));
                }
                if let Some(reply) = reply {
                    dialer.receive("host", &reply);
                }
            }
            for packet in to_dialer {
                dialer.receive("host", &packet);
            }
            host.deliver();
            dialer.deliver();
        }
    }

    #[test]
    fn peer_addresses_are_loopback_but_not_the_default() {
        let address = peer_loopback("0002abcdef");
        assert!(address.is_loopback());
        assert_ne!(address, Ipv4Addr::LOCALHOST);
        assert_eq!(address, peer_loopback("0002abcdef"));
        assert_ne!(address, peer_loopback("0002abcdee"));
    }

    #[tokio::test]
    async fn a_dialed_stream_reaches_the_host_service_and_back() {
        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind");
        let port = listener.local_addr().expect("addr").port();
        let server = tokio::spawn(async move {
            let (mut socket, from) = listener.accept().await.expect("accept");
            let mut request = vec![0u8; 5];
            socket.read_exact(&mut request).await.expect("read");
            socket.write_all(&[request.as_slice(), b" world"].concat()).await.expect("write");
            socket.shutdown().await.expect("finish");
            from
        });

        let mut host = Router::default();
        host.set_hosting(true);
        let mut dialer = Router::default();
        let ends = dialer.dial("host");
        let mut bridges = Vec::new();
        let mut pipe = pipe(ends);
        pipe.write_all(b"hello").await.expect("send");

        let mut reply = Vec::new();
        let read = async {
            let mut chunk = [0u8; 64];
            loop {
                let read = pipe.read(&mut chunk).await.expect("read");
                if read == 0 {
                    break;
                }
                reply.extend_from_slice(&chunk[..read]);
            }
        };
        tokio::pin!(read);
        loop {
            tokio::select! {
                () = &mut read => break,
                () = tokio::time::sleep(std::time::Duration::from_millis(5)) => {
                    shuttle(&mut host, &mut dialer, &mut bridges, port);
                }
            }
        }
        assert_eq!(reply, b"hello world");
        let from = server.await.expect("server");
        assert_eq!(from.ip(), std::net::IpAddr::V4(peer_loopback("dialer")));
    }

    /// The next packet `router` sends.
    fn next_packet(router: &mut Router) -> Vec<u8> {
        let mut packets = Vec::new();
        router.flush(|_, packet| {
            packets.push(packet.to_vec());
            Sent::Queued
        });
        packets.into_iter().next().expect("a packet")
    }

    #[tokio::test]
    async fn a_host_refuses_streams_when_not_hosting_and_past_the_cap() {
        let mut host = Router::default();
        let mut dialer = Router::default();
        let _first = dialer.dial("host");
        let refused = host.receive("dialer", &next_packet(&mut dialer));
        assert!(refused.accepted.is_none() && refused.reply.is_some());

        host.set_hosting(true);
        let mut kept = Vec::new();
        for _ in 0..crate::eos::router::MAX_STREAMS_PER_PEER {
            kept.push(dialer.dial("host"));
            let accepted = host.receive("dialer", &next_packet(&mut dialer)).accepted;
            kept.push(accepted.expect("accepted"));
        }
        let _extra = dialer.dial("host");
        assert!(host.receive("dialer", &next_packet(&mut dialer)).accepted.is_none());
        assert!(!host.set_hosting(false).is_empty(), "stopping resets accepted streams");
    }

    #[tokio::test]
    async fn a_full_eos_queue_holds_the_frame_until_there_is_room() {
        let mut dialer = Router::default();
        let _ends = dialer.dial("host");
        let mut attempts = 0;
        dialer.flush(|_, _| {
            attempts += 1;
            Sent::Full
        });
        let mut delivered = Vec::new();
        dialer.flush(|_, packet| {
            delivered.push(packet.to_vec());
            Sent::Queued
        });
        assert_eq!(attempts, 1, "a full queue stops the stream");
        assert_eq!(delivered.len(), 1, "the held open frame goes out once there is room");
        assert_eq!(dialer.len(), 1);
    }

    #[tokio::test]
    async fn a_dropped_task_resets_its_stream() {
        let mut dialer = Router::default();
        let ends = dialer.dial("host");
        let _open = next_packet(&mut dialer);
        drop(ends);
        let reset = crate::eos::frame::Frame::decode(&next_packet(&mut dialer)).expect("frame");
        assert_eq!(reset.kind, crate::eos::frame::Kind::Reset);
        assert_eq!(dialer.len(), 0);
    }
}
