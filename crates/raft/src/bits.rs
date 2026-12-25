//! Reads and writes small integers in 64-bit words, lowest bits first.
//!
//! These two types run once or twice per transition with widths that depend on
//! the state. They avoid branching on the position inside a word, because such
//! branches are unpredictable and used to dominate the cost of a search.

/// Enough for any state the bounds allow, with one spare word for the carry.
const CAPACITY: usize = 64;

pub struct Writer {
    words: [u64; CAPACITY],
    used: u32,
}

impl Writer {
    pub fn new() -> Self {
        Writer { words: [0; CAPACITY], used: 0 }
    }

    /// Writes the `width` low bits of `value`, whose other bits must be zero.
    #[inline(always)]
    pub fn put(&mut self, value: u64, width: u32) {
        debug_assert!(width < 64 && value >> width == 0);
        let word = (self.used >> 6) as usize;
        let shift = self.used & 63;
        self.words[word] |= value << shift;
        self.words[word + 1] = value >> 1 >> (63 - shift);
        self.used += width;
    }

    pub fn words(&self) -> &[u64] {
        &self.words[..self.used.div_ceil(64) as usize]
    }
}

pub struct Reader<'a> {
    words: &'a [u64],
    used: u32,
}

impl<'a> Reader<'a> {
    pub fn new(words: &'a [u64]) -> Self {
        Reader { words, used: 0 }
    }

    #[inline(always)]
    pub fn take(&mut self, width: u32) -> u64 {
        debug_assert!(width < 64);
        let word = (self.used >> 6) as usize;
        let shift = self.used & 63;
        let low = self.words.get(word).copied().unwrap_or(0) >> shift;
        let high = self.words.get(word + 1).copied().unwrap_or(0) << 1 << (63 - shift);
        self.used += width;
        (low | high) & ((1 << width) - 1)
    }

    /// Number of words read so far, the partly read one included.
    pub fn words_used(&self) -> usize {
        self.used.div_ceil(64) as usize
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn round_trips_any_mix_of_widths() {
        let mut seed = 1u64;
        for _ in 0..500 {
            let mut fields = Vec::new();
            let mut writer = Writer::new();
            for _ in 0..90 {
                seed = seed.wrapping_mul(6_364_136_223_846_793_005).wrapping_add(1);
                let width = (seed >> 58) as u32 % 41;
                let value = (seed >> 7) & ((1 << width) - 1);
                fields.push((value, width));
                writer.put(value, width);
            }
            let mut reader = Reader::new(writer.words());
            for &(value, width) in &fields {
                assert_eq!(reader.take(width), value);
            }
            assert_eq!(reader.words_used(), writer.words().len());
        }
    }
}
