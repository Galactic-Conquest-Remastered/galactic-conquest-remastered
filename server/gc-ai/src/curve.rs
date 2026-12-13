//! Response curves: named shapes that turn one input (stock held, rungs reached, opponent spawns) into a multiplier,
//! so each consideration is a tuning knob with a visible shape instead of a bare constant.

/// One response curve.
#[derive(Debug, Clone, Copy, PartialEq)]
pub(crate) enum Curve {
    /// 1 up to `knee`, then `1 / (1 + slope · (x − knee))`: no penalty until the input passes what is useful.
    FlatThenDrop { knee: f64, slope: f64 },
    /// `1 / (1 + slope · x)`: each unit of input costs a little less than the one before.
    Decay { slope: f64 },
    /// `x / (x + half)`: 0 at 0, ½ at `half`, approaching 1, for an input with no natural top.
    Saturate { half: f64 },
}

impl Curve {
    /// The curve's value at `x` (negative inputs read as 0).
    pub(crate) fn at(self, x: f64) -> f64 {
        let x = x.max(0.0);
        match self {
            Curve::FlatThenDrop { knee, slope } => 1.0 / (1.0 + slope * (x - knee).max(0.0)),
            Curve::Decay { slope } => 1.0 / (1.0 + slope * x),
            Curve::Saturate { half } => x / (x + half),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Curve;

    #[test]
    fn flat_then_drop_holds_full_value_up_to_its_knee_and_falls_after() {
        let curve = Curve::FlatThenDrop { knee: 5.0, slope: 0.1 };
        assert!((curve.at(0.0) - 1.0).abs() < 1e-9 && (curve.at(5.0) - 1.0).abs() < 1e-9);
        assert!((curve.at(15.0) - 0.5).abs() < 1e-9);
        assert!(curve.at(25.0) < curve.at(15.0));
    }

    #[test]
    fn decay_and_saturate_have_their_documented_midpoints() {
        assert!((Curve::Decay { slope: 0.5 }.at(2.0) - 0.5).abs() < 1e-9);
        let saturate = Curve::Saturate { half: 20.0 };
        assert!(saturate.at(0.0).abs() < 1e-9 && (saturate.at(20.0) - 0.5).abs() < 1e-9 && saturate.at(1e9) < 1.0);
    }
}
