use std::collections::VecDeque;

const CHUNK_WORDS: usize = 1 << 15;

/// A first-in first-out queue of encoded states.
///
/// Words live in fixed-size chunks that are reused once read, so the queue
/// never holds more than the states still waiting to be expanded.
pub struct Queue {
    chunks: VecDeque<Vec<u64>>,
    spare: Vec<Vec<u64>>,
    position: usize,
}

impl Queue {
    pub fn new() -> Self {
        Queue { chunks: VecDeque::new(), spare: Vec::new(), position: 0 }
    }

    pub fn bytes(&self) -> usize {
        (self.chunks.len() + self.spare.len()) * CHUNK_WORDS * 8
    }

    pub fn push(&mut self, words: &[u64]) {
        let fits = matches!(self.chunks.back(), Some(chunk) if chunk.len() + words.len() <= CHUNK_WORDS);
        if !fits {
            let chunk = self.spare.pop();
            self.chunks.push_back(chunk.unwrap_or_else(|| Vec::with_capacity(CHUNK_WORDS)));
        }
        self.chunks.back_mut().unwrap().extend_from_slice(words);
    }

    /// Lets `read` consume the state at the front. It returns its result along
    /// with the number of words used.
    pub fn pop<T>(&mut self, read: impl FnOnce(&[u64]) -> (T, usize)) -> Option<T> {
        let front = self.chunks.front()?;
        let (value, used) = read(&front[self.position..]);
        self.position += used;
        if self.position == front.len() {
            self.position = 0;
            let mut chunk = self.chunks.pop_front().unwrap();
            chunk.clear();
            self.spare.push(chunk);
        }
        Some(value)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn returns_states_in_order_and_reuses_chunks() {
        let mut queue = Queue::new();
        let mut expected = 0u64;
        for value in 0..200_000u64 {
            queue.push(&[value, value ^ 1, value ^ 2]);
            if value % 3 != 0 {
                let front = queue.pop(|words| (words[0], 3));
                assert_eq!(front, Some(expected));
                expected += 1;
            }
        }
        while let Some(front) = queue.pop(|words| (words[0], 3)) {
            assert_eq!(front, expected);
            expected += 1;
        }
        assert_eq!(expected, 200_000);
        assert!(queue.bytes() < 200_000 * 3 * 8);
    }
}
