//! The tunnel wire format: one EOS packet carries one frame of one multiplexed stream.

/// Largest EOS P2P packet (`EOS_P2P_MAX_PACKET_SIZE`).
pub const MAX_PACKET: usize = 1170;
/// Kind byte plus the big-endian stream id.
const HEADER: usize = 5;
/// Largest payload one frame can carry.
pub const MAX_PAYLOAD: usize = MAX_PACKET - HEADER;
/// Set on frames the dialing side sends, so both peers can dial each other without id clashes.
const FROM_DIALER: u8 = 0x80;

/// What a frame does to its stream.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// The dialer opens a new stream.
    Open,
    /// Bytes for the stream.
    Data,
    /// The sender will write no more; the other direction stays open.
    Finish,
    /// The stream is abandoned in both directions.
    Reset,
}

impl Kind {
    /// The kind's wire value, without the dialer bit.
    fn code(self) -> u8 {
        match self {
            Self::Open => 1,
            Self::Data => 2,
            Self::Finish => 3,
            Self::Reset => 4,
        }
    }

    /// The kind for a wire value, without the dialer bit.
    fn from_code(code: u8) -> Option<Self> {
        match code {
            1 => Some(Self::Open),
            2 => Some(Self::Data),
            3 => Some(Self::Finish),
            4 => Some(Self::Reset),
            _ => None,
        }
    }
}

/// One decoded frame.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Frame {
    /// What the frame does.
    pub kind: Kind,
    /// True when the sender dialed this stream.
    pub from_dialer: bool,
    /// The stream id the dialer picked.
    pub stream: u32,
    /// Stream bytes; empty for every kind but `Data`.
    pub payload: Vec<u8>,
}

impl Frame {
    /// A frame with no payload.
    pub fn control(kind: Kind, from_dialer: bool, stream: u32) -> Self {
        Self { kind, from_dialer, stream, payload: Vec::new() }
    }

    /// The frame as one packet; the payload must fit in `MAX_PAYLOAD`.
    pub fn encode(&self) -> Vec<u8> {
        debug_assert!(self.payload.len() <= MAX_PAYLOAD);
        let mut packet = Vec::with_capacity(HEADER + self.payload.len());
        let dialer = if self.from_dialer { FROM_DIALER } else { 0 };
        packet.push(self.kind.code() | dialer);
        packet.extend_from_slice(&self.stream.to_be_bytes());
        packet.extend_from_slice(&self.payload);
        packet
    }

    /// Reads one packet; `None` for a malformed one, which the caller drops.
    pub fn decode(packet: &[u8]) -> Option<Self> {
        let (&first, rest) = packet.split_first()?;
        let id: [u8; 4] = rest.get(..4)?.try_into().ok()?;
        let kind = Kind::from_code(first & !FROM_DIALER)?;
        let payload = rest[4..].to_vec();
        let bad_payload = match kind {
            Kind::Data => payload.is_empty() || payload.len() > MAX_PAYLOAD,
            Kind::Open | Kind::Finish | Kind::Reset => !payload.is_empty(),
        };
        if bad_payload {
            return None;
        }
        Some(Self { kind, from_dialer: first & FROM_DIALER != 0, stream: u32::from_be_bytes(id), payload })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn frames_round_trip() {
        let data = Frame { kind: Kind::Data, from_dialer: true, stream: 0xDEAD_BEEF, payload: vec![1, 2, 3] };
        assert_eq!(Frame::decode(&data.encode()), Some(data));
        let finish = Frame::control(Kind::Finish, false, 7);
        assert_eq!(Frame::decode(&finish.encode()), Some(finish));
    }

    #[test]
    fn a_full_frame_fits_one_packet() {
        let frame = Frame { kind: Kind::Data, from_dialer: false, stream: 1, payload: vec![0; MAX_PAYLOAD] };
        assert_eq!(frame.encode().len(), MAX_PACKET);
    }

    #[test]
    fn malformed_packets_are_refused() {
        assert_eq!(Frame::decode(&[]), None);
        assert_eq!(Frame::decode(&[2, 0, 0]), None);
        assert_eq!(Frame::decode(&[9, 0, 0, 0, 1]), None);
        assert_eq!(Frame::decode(&[1, 0, 0, 0, 1, 42]), None, "only data frames carry bytes");
        assert_eq!(Frame::decode(&[2, 0, 0, 0, 1]), None, "data frames must not be empty");
        let oversized = [&[2u8, 0, 0, 0, 1][..], &vec![0; MAX_PAYLOAD + 1]].concat();
        assert_eq!(Frame::decode(&oversized), None);
    }
}
