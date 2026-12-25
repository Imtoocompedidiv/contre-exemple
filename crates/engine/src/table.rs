/// A set of non-zero fingerprints with open addressing and linear probing.
///
/// The home slot of a fingerprint is given by its high bits, so doubling the
/// table reads the old slots and writes the new ones in increasing order. That
/// keeps growth friendly to the cache even when the table spans hundreds of
/// megabytes.
pub struct Table {
    slots: Vec<u64>,
    shift: u32,
    len: usize,
}

const INITIAL_BITS: u32 = 12;

impl Table {
    pub fn new() -> Self {
        Table { slots: vec![0; 1 << INITIAL_BITS], shift: 64 - INITIAL_BITS, len: 0 }
    }

    pub fn len(&self) -> usize {
        self.len
    }

    pub fn bytes(&self) -> usize {
        self.slots.len() * 8
    }

    /// Whether `margin` more insertions could push the load above three
    /// quarters.
    pub fn is_nearly_full(&self, margin: usize) -> bool {
        (self.len + margin) * 4 > self.slots.len() * 3
    }

    /// Inserts a fingerprint and returns whether it was absent.
    ///
    /// The caller grows the table first when [`Table::is_nearly_full`] says so.
    pub fn insert(&mut self, fingerprint: u64) -> bool {
        debug_assert!(fingerprint != 0 && !self.is_nearly_full(1));
        let mask = self.slots.len() - 1;
        let mut slot = (fingerprint >> self.shift) as usize;
        loop {
            let found = self.slots[slot];
            if found == fingerprint {
                return false;
            }
            if found == 0 {
                self.slots[slot] = fingerprint;
                self.len += 1;
                return true;
            }
            slot = (slot + 1) & mask;
        }
    }

    /// Doubles the table. Returns false, leaving it unchanged, when the system
    /// has no memory left to give.
    pub fn grow(&mut self) -> bool {
        let size = self.slots.len() * 2;
        let mut doubled = Vec::new();
        if doubled.try_reserve_exact(size).is_err() {
            return false;
        }
        doubled.resize(size, 0);
        let old = std::mem::replace(&mut self.slots, doubled);
        self.shift -= 1;
        self.len = 0;
        for fingerprint in old {
            if fingerprint != 0 {
                self.insert(fingerprint);
            }
        }
        true
    }
}

#[cfg(test)]
mod tests {
    use super::Table;
    use crate::fingerprint;

    #[test]
    fn keeps_every_fingerprint_across_growth() {
        let mut table = Table::new();
        for round in 0..2 {
            for value in 0..50_000u64 {
                if table.is_nearly_full(1) {
                    assert!(table.grow());
                }
                assert_eq!(table.insert(fingerprint(&[value])), round == 0);
            }
        }
        assert_eq!(table.len(), 50_000);
    }

    #[test]
    fn neighbours_wrap_around_the_end() {
        let mut table = Table::new();
        for low in 1..10 {
            assert!(table.insert(u64::MAX - low));
        }
        for low in 1..10 {
            assert!(!table.insert(u64::MAX - low));
        }
    }
}
