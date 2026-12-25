/// Condenses the identity of a state into 64 bits.
///
/// Each word goes through the splitmix64 finaliser, a bijection of 64-bit
/// integers with good avalanche. The result is never zero, which the table
/// reserves for empty slots.
pub fn fingerprint(words: &[u64]) -> u64 {
    let mut hash = 0x9e37_79b9_7f4a_7c15 ^ words.len() as u64;
    for &word in words {
        hash ^= word;
        hash = (hash ^ (hash >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        hash = (hash ^ (hash >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        hash ^= hash >> 31;
    }
    hash.max(1)
}

#[cfg(test)]
mod tests {
    use super::fingerprint;

    #[test]
    fn length_and_order_matter() {
        assert_ne!(fingerprint(&[1, 2]), fingerprint(&[2, 1]));
        assert_ne!(fingerprint(&[0]), fingerprint(&[0, 0]));
        assert_ne!(fingerprint(&[]), 0);
    }

    #[test]
    fn single_bit_flips_change_about_half_of_the_output() {
        let mut total = 0;
        for bit in 0..64 {
            total += (fingerprint(&[7, 0]) ^ fingerprint(&[7, 1 << bit])).count_ones();
        }
        let mean = f64::from(total) / 64.0;
        assert!((28.0..36.0).contains(&mean), "mean flips: {mean}");
    }
}
