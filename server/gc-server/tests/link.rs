//! Runs the plugin link over real loopback sockets: a plugin that dials in, and a master that dials out.

use std::sync::Arc;
use std::time::Duration;

use gc_battle::link::{Channel, Hello, Message, Said, Show};
use gc_server::inbox::Request;
use gc_server::ingest::Ingest;
use gc_server::link;
use tokio::io::{AsyncBufReadExt as _, AsyncWriteExt as _, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::mpsc;

/// How long a test waits for anything to arrive.
const WAIT: Duration = Duration::from_secs(5);
/// Longest line the listener reads before it checks the hello (`HELLO_MAX_BYTES` in `link/listener.rs`).
const HELLO_MAX_BYTES: usize = 1024;

/// A battle line from Leia on team 1.
fn said() -> Message {
    Message::Said(Said { channel: Channel::All, team: 1, persona: "Leia".into(), user_id: None, text: "for the rebellion".into() })
}

/// The next request the campaign receives.
async fn next(requests: &mut mpsc::Receiver<Request>) -> Request {
    tokio::time::timeout(WAIT, requests.recv()).await.expect("timed out").expect("inbox closed")
}

/// The next line the fake plugin reads.
async fn read_line(reader: &mut BufReader<tokio::net::tcp::OwnedReadHalf>) -> String {
    let mut line = String::new();
    tokio::time::timeout(WAIT, reader.read_line(&mut line)).await.expect("timed out").unwrap();
    line
}

#[tokio::test]
async fn a_plugin_that_dials_in_with_the_secret_carries_chat_both_ways() {
    let ingest = Arc::new(Ingest::default());
    let (inbox, mut requests) = mpsc::channel(8);
    ingest.arm("match", "secret", inbox.downgrade());
    let port = link::serve(Arc::clone(&ingest)).await.unwrap();

    let (read, mut write) = TcpStream::connect(("127.0.0.1", port)).await.unwrap().into_split();
    let hello = Message::Hello(Hello { match_key: "match".into(), secret: "secret".into() });
    write.write_all(format!("{}{}", hello.to_line(), said().to_line()).as_bytes()).await.unwrap();

    let Request::LinkOpened { match_key, link } = next(&mut requests).await else { panic!("expected the link to open") };
    assert_eq!(match_key, "match");
    let Request::BattleChat { said: heard, .. } = next(&mut requests).await else { panic!("expected battle chat") };
    assert_eq!(heard.text, "for the rebellion");

    let show = Message::Show(Show { team: None, lines: vec!["Han: on my way".into()], replay: false });
    assert!(link.send(&show));
    let mut reader = BufReader::new(read);
    assert_eq!(Message::parse(read_line(&mut reader).await.trim()).unwrap(), show);
}

#[tokio::test]
async fn a_plugin_with_the_wrong_secret_is_turned_away() {
    let ingest = Arc::new(Ingest::default());
    let (inbox, mut requests) = mpsc::channel(8);
    ingest.arm("match", "secret", inbox.downgrade());
    let port = link::serve(Arc::clone(&ingest)).await.unwrap();

    let (read, mut write) = TcpStream::connect(("127.0.0.1", port)).await.unwrap().into_split();
    let hello = Message::Hello(Hello { match_key: "match".into(), secret: "guess".into() });
    write.write_all(format!("{}{}", hello.to_line(), said().to_line()).as_bytes()).await.unwrap();

    assert_eq!(read_line(&mut BufReader::new(read)).await, "", "the master closes the link");
    assert!(requests.try_recv().is_err(), "nothing reached the campaign");
}

#[tokio::test]
async fn the_master_dials_a_listening_plugin_proves_the_secret_and_hangs_up_when_dropped() {
    let plugin = TcpListener::bind(("127.0.0.1", 0)).await.unwrap();
    let addr = plugin.local_addr().unwrap();
    let (inbox, mut requests) = mpsc::channel(8);
    let dialer = link::dial(addr, Hello { match_key: "match".into(), secret: "secret".into() }, inbox.downgrade());

    let (stream, _) = tokio::time::timeout(WAIT, plugin.accept()).await.unwrap().unwrap();
    let (read, mut write) = stream.into_split();
    let mut reader = BufReader::new(read);
    let Message::Hello(hello) = Message::parse(read_line(&mut reader).await.trim()).unwrap() else { panic!("expected a hello") };
    assert_eq!((hello.match_key.as_str(), hello.secret.as_str()), ("match", "secret"));
    let opened = next(&mut requests).await;
    assert!(matches!(opened, Request::LinkOpened { .. }), "the campaign holds the link; dropping its end would close it");
    write.write_all(said().to_line().as_bytes()).await.unwrap();
    assert!(matches!(next(&mut requests).await, Request::BattleChat { .. }));

    drop(dialer);
    assert_eq!(read_line(&mut reader).await, "", "dropping the dialer closes the link");
}

#[tokio::test]
async fn a_hello_longer_than_the_hello_limit_is_refused_even_when_its_newline_arrives_with_it() {
    let ingest = Arc::new(Ingest::default());
    let (inbox, mut requests) = mpsc::channel(8);
    ingest.arm("match", "secret", inbox.downgrade());
    let port = link::serve(Arc::clone(&ingest)).await.unwrap();
    let hello = Message::Hello(Hello { match_key: "match".into(), secret: "secret".into() }).to_line();
    let padded = format!("{}{}\n", hello.trim_end(), " ".repeat(HELLO_MAX_BYTES * 2));

    let (read, mut write) = TcpStream::connect(("127.0.0.1", port)).await.unwrap().into_split();
    write.write_all(padded.as_bytes()).await.unwrap();

    let mut line = String::new();
    let closed = tokio::time::timeout(WAIT, BufReader::new(read).read_line(&mut line)).await;

    assert!(matches!(closed, Ok(Ok(0) | Err(_))), "an over-long hello was read whole and its link kept open");
    assert!(requests.try_recv().is_err(), "an over-long hello opened a link");
}
