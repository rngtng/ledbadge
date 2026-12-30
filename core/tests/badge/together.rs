use crate::rig::{FRAME_MILLIS, Rig};
use badge_core::storage::Object;
use badge_core::{Button, HEIGHT, Levels, RadioMode, WIDTH, protocol::Command};
use badge_film::{Settings, encode};

/// The position of the app in the menu.
const TOGETHER: u8 = 10;

/// Badges that hear each other. Their own clocks do not agree.
struct Crowd {
    rigs: Vec<Rig>,
}

impl Crowd {
    /// Opens the app on one badge after the other, a second apart.
    fn of(badges: u32) -> Self {
        let mut crowd = Self { rigs: Vec::new() };
        for i in 0..badges {
            let mut rig = Rig::new();
            rig.wait(777 * i * i);
            rig.usb(Command::Open, &[TOGETHER]);
            crowd.rigs.push(rig);
            crowd.wait(1000);
        }
        crowd
    }

    fn frame(&mut self) -> Vec<Levels> {
        let frames = self.rigs.iter_mut().map(|rig| rig.frame(rig.now() + FRAME_MILLIS)).collect();
        let beacons: Vec<_> = self.rigs.iter().map(|rig| rig.board.beacon.unwrap()).collect();
        for (to, rig) in self.rigs.iter_mut().enumerate() {
            for (from, beacon) in beacons.iter().enumerate().filter(|(from, _)| *from != to) {
                rig.badge.heard_beacon([from as u8; 6], *beacon);
            }
        }
        frames
    }

    fn wait(&mut self, millis: u32) {
        for _ in 0..millis / FRAME_MILLIS {
            self.frame();
        }
    }
}

/// The order in which a wave from one badge reaches them all. `prepare` gets the
/// badges before.
fn order_of_wave(from: usize, prepare: impl Fn(&mut Crowd)) -> Vec<usize> {
    let [mut still, mut waving] = [(), ()].map(|()| {
        let mut crowd = Crowd::of(3);
        prepare(&mut crowd);
        crowd.wait(8000);
        crowd
    });
    waving.rigs[from].press(Button::Top);
    let mut reached = Vec::new();
    for _ in 0..200 {
        for (i, (still, waving)) in still.frame().iter().zip(waving.frame()).enumerate() {
            if *still != waving && !reached.contains(&i) {
                reached.push(i);
            }
        }
    }
    reached
}

#[test]
fn badges_line_up_in_the_order_in_which_they_joined() {
    assert_eq!(order_of_wave(0, |_| {}), [0, 1, 2]);
    assert_eq!(order_of_wave(2, |_| {}), [2, 1, 0]);
}

#[test]
fn the_side_button_moves_a_badge_to_the_right_end() {
    assert_eq!(order_of_wave(1, |crowd| crowd.rigs[0].press(Button::Side)), [1, 2, 0]);
}

#[test]
fn badges_agree_on_the_time_of_the_one_that_was_there_first() {
    let mut crowd = Crowd::of(3);
    assert_eq!(crowd.rigs[0].board.radio, RadioMode::Together);
    crowd.wait(1000);
    let times = crowd.rigs.iter().map(|rig| rig.board.beacon.unwrap().time);
    // The first one opened the app four seconds ago, and drew its first frame then.
    assert_eq!(times.collect::<Vec<_>>(), [4000; 3]);
}

const PICTURES: usize = 200;
const PICTURE_MILLIS: u32 = 40;

/// The part of a film for the badge at `place`. A bar runs through the row, a column
/// with every picture, and starts again after two panels.
fn part(place: usize) -> Vec<u8> {
    let picture = |n: usize| {
        let bar = (n % (2 * WIDTH)).checked_sub(place * WIDTH);
        (0..WIDTH * HEIGHT).map(move |i| if Some(i / HEIGHT) == bar { 255 } else { 0 })
    };
    let pictures: Vec<u8> = (0..PICTURES).flat_map(picture).collect();
    let settings = Settings { picture_millis: PICTURE_MILLIS as u8, max: 15, blends: false, is_part: true };
    encode(&pictures, &settings, 0.001)
}

/// Where the bar is in the row. `None` if there is not exactly one.
fn bar(frames: &[Levels]) -> Option<usize> {
    let columns: Vec<_> = frames.iter().flatten().collect();
    let mut lit = (0..columns.len()).filter(|&x| columns[x].iter().any(|&level| level > 0));
    lit.next().filter(|_| lit.next().is_none())
}

/// Two badges that got their parts `pause` milliseconds after each other.
fn pair_with_film(pause: u32) -> Crowd {
    let mut crowd = Crowd { rigs: Vec::new() };
    for place in 0..2 {
        let mut rig = Rig::new();
        rig.wait(1234 * place as u32);
        rig.store(Object::Film, &part(place));
        crowd.rigs.push(rig);
        crowd.wait(pause);
    }
    crowd
}

#[test]
fn a_wide_film_runs_from_badge_to_badge() {
    // The second badge comes in the middle of the film and has to catch up.
    let mut crowd = pair_with_film(5000);
    let bars: Vec<_> = (0..1000).map(|_| bar(&crowd.frame()).expect("both show the same picture")).collect();
    for x in 0..2 * WIDTH {
        assert!(bars.contains(&x), "column {x}");
    }
    // It never goes back, except to begin again.
    assert!(bars.windows(2).all(|pair| pair[1] == pair[0] || pair[1] == pair[0] + 1 || pair[1] == 0));
}

#[test]
fn a_badge_catches_up_with_the_film_soon() {
    let mut crowd = pair_with_film(6000);
    crowd.rigs[1].press(Button::Side);
    crowd.wait(4000);
    crowd.rigs[1].restart();
    // The clock of a badge that starts again begins at 0.
    let frames = (0..100).map(|_| bar(&crowd.frame()).is_some()).collect::<Vec<_>>();
    let in_step = frames.iter().rposition(|&is_one| !is_one).map_or(0, |last| last + 1);
    assert!(in_step < 80, "after {in_step} frames");
}

#[test]
fn a_wave_runs_through_a_film_only_after_a_press() {
    let mut crowd = pair_with_film(1000);
    assert!((0..200).all(|_| bar(&crowd.frame()).is_some()));
    crowd.rigs[0].press(Button::Top);
    assert!((0..200).any(|_| bar(&crowd.frame()).is_none()));
}

#[test]
fn a_part_of_a_film_comes_back_after_a_restart_if_the_user_keeps_it() {
    let mut crowd = pair_with_film(2000);
    // Settings are saved after a while.
    let mut comes_back = |press: Option<Button>| {
        press.into_iter().for_each(|button| crowd.rigs[0].press(button));
        crowd.wait(4000);
        let rig = &mut crowd.rigs[0];
        rig.restart();
        rig.wait(20);
        rig.board.radio == RadioMode::Together
    };
    assert!(comes_back(Some(Button::Side)));
    assert!(comes_back(None));
    // Another press ends that.
    assert!(!comes_back(Some(Button::Side)));
}

#[test]
fn a_connected_phone_does_not_stop_the_film() {
    let mut crowd = pair_with_film(1000);
    let rig = &mut crowd.rigs[0];
    rig.phone_connected(true);
    let start = rig.now();
    let lit = (0..400).filter(|n| rig.lit(start + n * FRAME_MILLIS) == HEIGHT).count();
    assert!((100..400).contains(&lit), "{lit} frames with the bar");
}

#[test]
fn only_parts_of_a_film_need_other_badges() {
    let mut rig = Rig::new();
    let mut film = part(0);
    const IS_PART: u8 = 0x20;
    film[1] &= !IS_PART;
    rig.store(Object::Film, &film);
    rig.wait(20);
    assert_ne!(rig.board.radio, RadioMode::Together);
}

#[test]
fn a_phone_can_come_back_for_a_while_after_the_link_broke() {
    let mut crowd = pair_with_film(1000);
    let rig = &mut crowd.rigs[0];
    rig.phone_connected(true);
    rig.wait(1000);
    rig.phone_connected(false);
    rig.wait(20);
    assert_eq!(rig.board.radio, RadioMode::Paired);
    rig.wait(16_000);
    assert_eq!(rig.board.radio, RadioMode::Together);
}

#[test]
fn a_part_that_is_chosen_among_the_effects_needs_other_badges() {
    const FILM: u8 = 255;
    let mut rig = Rig::new();
    rig.store(Object::Film, &part(0));
    rig.press(Button::TopLong);
    // The slideshow. Its effects come first, then Bad Apple and the film.
    rig.usb(Command::Open, &[2]);
    for _ in 0..=badge_core::EFFECTS.len() {
        rig.wait(20);
        rig.press(Button::Top);
    }
    // Effects that use the name are left out, so the film may come sooner.
    for _ in 0..badge_core::EFFECTS.len() + 2 {
        rig.press(Button::Side);
        rig.wait(20);
        if rig.usb(Command::GetSettings, &[])[5] == FILM {
            assert_eq!(rig.board.radio, RadioMode::Together);
            return;
        }
        rig.press(Button::Side);
        rig.press(Button::Top);
        rig.wait(20);
    }
    panic!("the film does not come");
}
