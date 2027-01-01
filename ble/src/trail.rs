//! For finding out why pairing fails: a letter for each step of the last try.

pub const TRAIL_LEN: usize = 21;

pub struct Trail {
    letters: [u8; TRAIL_LEN],
    len: usize,
}

impl Trail {
    pub const fn new() -> Self {
        Self { letters: [0; TRAIL_LEN], len: 0 }
    }

    pub fn clear(&mut self) {
        *self = Self::new();
    }

    /// Runs from flash, unlike its callers in the link layer.
    #[inline(never)]
    pub fn add(&mut self, letter: u8) {
        // The last place stays for how it ended.
        let at = self.len.min(TRAIL_LEN - 1);
        self.letters[at] = letter;
        self.len = at + 1;
    }

    /// For what comes often: leaves room for how it ends.
    #[inline(never)]
    pub fn add_early(&mut self, letter: u8) {
        if self.len < TRAIL_LEN - 6 {
            self.add(letter);
        }
    }

    /// A letter and a number as a hexadecimal digit.
    pub fn add_number(&mut self, letter: u8, number: u8) {
        self.add(letter);
        self.add(b"0123456789ABCDEF"[usize::from(number & 15)]);
    }

    pub fn letters(&self) -> [u8; TRAIL_LEN] {
        self.letters
    }
}
