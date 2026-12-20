//! The stream table: turns tunnel frames into per-stream channels and back, with no EOS calls.
//!
//! The EOS worker owns one router. Local stream tasks talk to it through bounded channels; the worker
//! feeds it received packets and hands it a send function that may report a full EOS queue.

use std::collections::{HashMap, VecDeque};

use tokio::sync::mpsc::{self, error::TryRecvError, error::TrySendError};

use super::frame::{Frame, Kind};

/// An EOS product user id in its string form.
pub type PeerId = String;

/// Messages a channel holds in each direction.
const CHANNEL_DEPTH: usize = 64;
/// Unread bytes one stream may queue before it is reset, so a slow reader cannot grow host memory.
const MAX_BACKLOG_BYTES: usize = 1 << 20;
/// Unread frames one stream may queue before it is reset, so tiny or control frames cannot grow the deque without bound.
const MAX_BACKLOG_FRAMES: usize = 1024;
/// Streams one peer may hold open on a host; gc-master allows 16 connections per address.
pub const MAX_STREAMS_PER_PEER: usize = 16;
/// Most streams peers may hold open on this host at once, whatever their number of identities.
pub const MAX_STREAMS_TOTAL: usize = 256;

/// What a local stream task sends toward the peer.
#[derive(Debug, PartialEq, Eq)]
pub enum Outbound {
    /// Bytes to send.
    Data(Vec<u8>),
    /// The local side will write no more.
    Finish,
    /// Abandon the stream.
    Reset,
}

/// What the peer sent to a local stream task.
#[derive(Debug, PartialEq, Eq)]
pub enum Inbound {
    /// Bytes received.
    Data(Vec<u8>),
    /// The peer will write no more.
    Finish,
    /// The peer abandoned the stream.
    Reset,
}

/// The local task's ends of one stream.
#[derive(Debug)]
pub struct StreamEnds {
    /// Toward the peer.
    pub to_peer: mpsc::Sender<Outbound>,
    /// From the peer.
    pub from_peer: mpsc::Receiver<Inbound>,
}

/// How a send attempt went.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Sent {
    /// EOS queued the packet.
    Queued,
    /// The outgoing queue is full; try again later.
    Full,
    /// The packet cannot be sent to this peer.
    Failed,
}

/// Identifies a stream: the peer, the dialer's id, and whether this side dialed.
#[derive(Debug, Clone, PartialEq, Eq, Hash)]
struct Key {
    peer: PeerId,
    stream: u32,
    dialed: bool,
}

/// One open stream as the router sees it.
#[derive(Debug)]
struct Slot {
    to_task: mpsc::Sender<Inbound>,
    from_task: mpsc::Receiver<Outbound>,
    backlog: VecDeque<Inbound>,
    backlog_bytes: usize,
    held: Option<Vec<u8>>,
    sent_finish: bool,
    got_finish: bool,
    dead: bool,
}

impl Slot {
    /// A slot and the task's ends.
    fn pair() -> (Self, StreamEnds) {
        let (to_task, from_peer) = mpsc::channel(CHANNEL_DEPTH);
        let (to_peer, from_task) = mpsc::channel(CHANNEL_DEPTH);
        let slot = Self {
            to_task,
            from_task,
            backlog: VecDeque::new(),
            backlog_bytes: 0,
            held: None,
            sent_finish: false,
            got_finish: false,
            dead: false,
        };
        (slot, StreamEnds { to_peer, from_peer })
    }

    /// Queues a message for the task, failing when the backlog is over its byte or frame cap.
    fn push(&mut self, message: Inbound) -> bool {
        if let Inbound::Data(bytes) = &message {
            self.backlog_bytes += bytes.len();
        }
        self.backlog.push_back(message);
        self.backlog_bytes <= MAX_BACKLOG_BYTES && self.backlog.len() <= MAX_BACKLOG_FRAMES
    }

    /// Moves backlog into the task's channel until it is full.
    fn deliver(&mut self) {
        while let Some(message) = self.backlog.pop_front() {
            let size = match &message {
                Inbound::Data(bytes) => bytes.len(),
                _ => 0,
            };
            match self.to_task.try_send(message) {
                Ok(()) => self.backlog_bytes -= size,
                Err(TrySendError::Full(message)) => {
                    self.backlog.push_front(message);
                    return;
                }
                Err(TrySendError::Closed(_)) => {
                    self.backlog.clear();
                    self.backlog_bytes = 0;
                    return;
                }
            }
        }
    }

    /// True once both directions finished and everything was delivered.
    fn finished(&self) -> bool {
        self.sent_finish && self.got_finish && self.backlog.is_empty() && self.held.is_none()
    }
}

/// What a received packet asks of the worker.
#[derive(Debug, Default)]
pub struct Received {
    /// A new stream this host accepted; the worker bridges it to gc-master.
    pub accepted: Option<StreamEnds>,
    /// A frame to send straight back to the peer.
    pub reply: Option<Vec<u8>>,
}

/// Every stream this app has open over EOS.
#[derive(Debug, Default)]
pub struct Router {
    slots: HashMap<Key, Slot>,
    next_stream: u32,
    hosting: bool,
}

impl Router {
    /// Accepts streams that peers open, or stops and resets the accepted ones.
    pub fn set_hosting(&mut self, hosting: bool) -> Vec<(PeerId, Vec<u8>)> {
        self.hosting = hosting;
        if hosting {
            return Vec::new();
        }
        let accepted: Vec<Key> = self.slots.keys().filter(|key| !key.dialed).cloned().collect();
        accepted
            .into_iter()
            .map(|key| {
                if let Some(mut slot) = self.slots.remove(&key) {
                    slot.push(Inbound::Reset);
                    slot.deliver();
                }
                (key.peer.clone(), Frame::control(Kind::Reset, false, key.stream).encode())
            })
            .collect()
    }

    /// True while peers may open streams to this app.
    pub fn hosting(&self) -> bool {
        self.hosting
    }

    /// Opens a stream to `peer`; the open frame goes out with the next flush.
    pub fn dial(&mut self, peer: &str) -> StreamEnds {
        self.next_stream = self.next_stream.wrapping_add(1);
        let stream = self.next_stream;
        let (mut slot, ends) = Slot::pair();
        slot.held = Some(Frame::control(Kind::Open, true, stream).encode());
        self.slots.insert(Key { peer: peer.to_owned(), stream, dialed: true }, slot);
        ends
    }

    /// Applies one packet from `peer`.
    pub fn receive(&mut self, peer: &str, packet: &[u8]) -> Received {
        let Some(frame) = Frame::decode(packet) else { return Received::default() };
        let key = Key { peer: peer.to_owned(), stream: frame.stream, dialed: !frame.from_dialer };
        if frame.kind == Kind::Open {
            return self.accept(key, frame.from_dialer);
        }
        let Some(slot) = self.slots.get_mut(&key) else { return Received::default() };
        if slot.dead {
            return Received::default();
        }
        let within_cap = match frame.kind {
            Kind::Data => {
                if slot.got_finish {
                    return Received::default();
                }
                slot.push(Inbound::Data(frame.payload))
            }
            Kind::Finish => {
                if slot.got_finish {
                    return Received::default();
                }
                slot.got_finish = true;
                slot.push(Inbound::Finish)
            }
            Kind::Reset => {
                slot.push(Inbound::Reset);
                slot.dead = true;
                true
            }
            Kind::Open => true,
        };
        if within_cap {
            return Received::default();
        }
        slot.dead = true;
        slot.backlog.clear();
        slot.backlog.push_back(Inbound::Reset);
        Received { accepted: None, reply: Some(Frame::control(Kind::Reset, key.dialed, key.stream).encode()) }
    }

    /// Starts a stream a peer opened, when hosting and under the per-peer cap.
    fn accept(&mut self, key: Key, from_dialer: bool) -> Received {
        let open = self.slots.keys().filter(|other| other.peer == key.peer && !other.dialed).count();
        let accepted = self.slots.keys().filter(|other| !other.dialed).count();
        if !from_dialer || !self.hosting || open >= MAX_STREAMS_PER_PEER || accepted >= MAX_STREAMS_TOTAL || self.slots.contains_key(&key) {
            return Received { accepted: None, reply: Some(Frame::control(Kind::Reset, false, key.stream).encode()) };
        }
        let (slot, ends) = Slot::pair();
        self.slots.insert(key, slot);
        Received { accepted: Some(ends), reply: None }
    }

    /// Hands queued peer bytes to the local tasks.
    pub fn deliver(&mut self) {
        for slot in self.slots.values_mut() {
            slot.deliver();
        }
    }

    /// Sends what local tasks wrote, stopping a stream at a full queue, then drops finished streams.
    pub fn flush(&mut self, mut send: impl FnMut(&str, &[u8]) -> Sent) {
        for (key, slot) in &mut self.slots {
            loop {
                let packet = match slot.held.take() {
                    Some(packet) => packet,
                    None if slot.dead => break,
                    None => match next_frame(key, slot) {
                        Some(packet) => packet,
                        None => break,
                    },
                };
                match send(&key.peer, &packet) {
                    Sent::Queued => {}
                    Sent::Full => {
                        slot.held = Some(packet);
                        break;
                    }
                    Sent::Failed => {
                        slot.dead = true;
                        slot.backlog.push_back(Inbound::Reset);
                        break;
                    }
                }
            }
        }
        self.slots.retain(|_, slot| {
            slot.deliver();
            let task_gone = slot.to_task.is_closed() && slot.sent_finish && slot.held.is_none();
            let drained = slot.dead && slot.backlog.is_empty() && slot.held.is_none();
            !(slot.finished() || task_gone || drained)
        });
    }

    /// Resets every stream with `peer` after EOS closed the connection.
    pub fn peer_closed(&mut self, peer: &str) {
        for (key, slot) in &mut self.slots {
            if key.peer == peer && !slot.dead {
                slot.dead = true;
                slot.held = None;
                slot.push(Inbound::Reset);
                slot.deliver();
            }
        }
    }

    /// True while `peer` has any non-dead stream in the table.
    pub fn has_peer(&self, peer: &str) -> bool {
        self.slots.iter().any(|(key, slot)| key.peer == peer && !slot.dead)
    }

    /// Number of open streams.
    #[cfg(test)]
    pub fn len(&self) -> usize {
        self.slots.len()
    }
}

/// The next packet a stream's task wants sent, if any.
fn next_frame(key: &Key, slot: &mut Slot) -> Option<Vec<u8>> {
    if slot.sent_finish {
        return None;
    }
    let (kind, payload) = match slot.from_task.try_recv() {
        Ok(Outbound::Data(bytes)) => (Kind::Data, bytes),
        Ok(Outbound::Finish) => {
            slot.sent_finish = true;
            (Kind::Finish, Vec::new())
        }
        Ok(Outbound::Reset) | Err(TryRecvError::Disconnected) => {
            slot.dead = true;
            slot.backlog.clear();
            (Kind::Reset, Vec::new())
        }
        Err(TryRecvError::Empty) => return None,
    };
    Some(Frame { kind, from_dialer: key.dialed, stream: key.stream, payload }.encode())
}

#[cfg(test)]
mod review_tests {
    use super::*;

    /// Many free EOS identities each opening the per-peer maximum cannot pile up unbounded streams on the host.
    #[test]
    fn streams_from_many_peers_are_capped_in_total() {
        let mut router = Router::default();
        router.set_hosting(true);
        let mut accepted = 0;
        for peer in 0..100 {
            for stream in 0..MAX_STREAMS_PER_PEER as u32 {
                let open = Frame::control(Kind::Open, true, stream).encode();
                if router.receive(&format!("{peer:032x}"), &open).accepted.is_some() {
                    accepted += 1;
                }
            }
        }
        assert!(accepted <= 256, "the host accepted {accepted} streams with no total cap");
    }

    /// Tiny data frames on a stalled stream hit the frame cap and reset the stream instead of growing memory forever.
    #[test]
    fn tiny_data_frames_are_capped_by_frame_count() {
        let mut router = Router::default();
        router.set_hosting(true);
        let open = Frame::control(Kind::Open, true, 1).encode();
        let _ends = router.receive("peer", &open).accepted.expect("accepted");
        let tiny = Frame { kind: Kind::Data, from_dialer: true, stream: 1, payload: vec![b'x'] }.encode();
        let mut reset_at = None;
        for index in 0..=(MAX_BACKLOG_FRAMES + 4) {
            if router.receive("peer", &tiny).reply.is_some() {
                reset_at = Some(index);
                break;
            }
        }
        assert_eq!(reset_at, Some(MAX_BACKLOG_FRAMES), "stream did not reset when the frame backlog hit its cap");
    }

    /// Repeated finish frames on a stalled stream are ignored after the first one.
    #[test]
    fn duplicate_finish_frames_do_not_grow_the_backlog() {
        let mut router = Router::default();
        router.set_hosting(true);
        let open = Frame::control(Kind::Open, true, 1).encode();
        let _ends = router.receive("peer", &open).accepted.expect("accepted");
        let finish = Frame::control(Kind::Finish, true, 1).encode();
        for _ in 0..(MAX_BACKLOG_FRAMES * 2) {
            assert!(router.receive("peer", &finish).reply.is_none());
        }
        let slot = router.slots.values().next().expect("slot");
        assert_eq!(slot.backlog.len(), 1);
    }
}
