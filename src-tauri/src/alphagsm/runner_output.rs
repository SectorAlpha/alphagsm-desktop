use std::io::{self, BufRead};
use std::time::{Duration, Instant};

const PROGRESS_INTERVAL: Duration = Duration::from_millis(100);

/// Limits redrawn progress to one update per interval, holding the newest so
/// that the final value still precedes the next normal line or end of output.
#[derive(Default)]
struct ProgressThrottle {
    emitted_at: Option<Instant>,
    pending: Option<String>,
}

impl ProgressThrottle {
    fn push(
        &mut self,
        line: String,
        replace: bool,
        now: Instant,
        emit: &mut impl FnMut(String, bool),
    ) {
        if !replace {
            self.flush(emit);
            emit(line, false);
        } else if self
            .emitted_at
            .is_some_and(|at| now.duration_since(at) < PROGRESS_INTERVAL)
        {
            self.pending = Some(line);
        } else {
            self.pending = None;
            self.emitted_at = Some(now);
            emit(line, true);
        }
    }

    fn flush(&mut self, emit: &mut impl FnMut(String, bool)) {
        if let Some(line) = self.pending.take() {
            emit(line, true);
        }
    }
}

/// Emit each line as soon as it ends. A carriage return ends a line too, so
/// download progress redrawn in place arrives live. The flag marks a line ended
/// by a bare `\r`, which the next one replaces; `\r\n` is one ordinary break.
pub(crate) fn read_output_lines(
    reader: impl BufRead,
    mut emit: impl FnMut(String, bool),
) -> io::Result<()> {
    let mut throttle = ProgressThrottle::default();
    let result = split_lines(reader, |line, replace| {
        throttle.push(line, replace, Instant::now(), &mut emit)
    });
    throttle.flush(&mut emit);
    result
}

fn split_lines(mut reader: impl BufRead, mut emit: impl FnMut(String, bool)) -> io::Result<()> {
    // External tools can use a Windows code page instead of UTF-8. Keep
    // draining their pipe: dropping it on a decoding error breaks setup.
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let mut line = Vec::new();
    // A carriage return ended `line`; the next byte says whether it was CRLF.
    let mut returned = false;
    loop {
        let buffer = match reader.fill_buf() {
            Ok(buffer) => buffer,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if buffer.is_empty() {
            break;
        }
        for &byte in buffer {
            match byte {
                b'\r' => returned = !line.is_empty(),
                b'\n' => {
                    emit(text(&line), false);
                    line.clear();
                    returned = false;
                }
                _ => {
                    if returned {
                        emit(text(&line), true);
                        line.clear();
                        returned = false;
                    }
                    line.push(byte);
                }
            }
        }
        let used = buffer.len();
        reader.consume(used);
    }
    if !line.is_empty() {
        emit(text(&line), returned);
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn forwards_utf8_lines_and_ends_an_unterminated_line_at_a_carriage_return() {
        let mut lines = Vec::new();
        read_output_lines(
            Cursor::new("Server created\r\nAlphaGSM — setup\n\nlast\r"),
            |line, _| lines.push(line),
        )
        .unwrap();
        assert_eq!(lines, ["Server created", "AlphaGSM — setup", "", "last"]);
    }

    fn lines_of(reader: impl BufRead) -> Vec<String> {
        let mut lines = Vec::new();
        read_output_lines(reader, |line, _| lines.push(line)).unwrap();
        lines
    }

    #[test]
    fn carriage_return_progress_emits_each_update() {
        assert_eq!(lines_of(Cursor::new(b"a 5%\rb 99%\n")), ["a 5%", "b 99%"]);
        assert_eq!(
            lines_of(Cursor::new(b"\r 5%\r\r 99%\r\r\ndone\n")),
            [" 5%", " 99%", "done"]
        );
    }

    #[test]
    fn crlf_is_one_break_even_when_split_between_reads() {
        // A one-byte buffer puts every CR and LF in separate reads.
        let reader = io::BufReader::with_capacity(1, Cursor::new(b"a\r\n\r\nb\r\n"));
        assert_eq!(lines_of(reader), ["a", "", "b"]);
    }

    #[test]
    fn carriage_return_update_is_emitted_once_the_next_update_starts() {
        struct Stalls(bool);
        impl io::Read for Stalls {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                if std::mem::replace(&mut self.0, true) {
                    return Err(io::Error::new(io::ErrorKind::BrokenPipe, "stalled"));
                }
                buffer[..4].copy_from_slice(b"5%\r ");
                Ok(4)
            }
        }
        let mut lines = Vec::new();
        let result = read_output_lines(io::BufReader::new(Stalls(false)), |line, _| {
            lines.push(line)
        });
        assert!(result.is_err());
        assert_eq!(lines, ["5%"]);
    }

    #[test]
    fn invalid_utf8_line_is_lossy_not_fatal() {
        assert_eq!(
            lines_of(Cursor::new(b"bad \xff\rnext\n")),
            ["bad \u{fffd}", "next"]
        );
    }

    fn flagged(reader: impl BufRead) -> Vec<(String, bool)> {
        let mut lines = Vec::new();
        read_output_lines(reader, |line, replace| lines.push((line, replace))).unwrap();
        lines
    }

    fn update(line: &str) -> (String, bool) {
        (line.into(), true)
    }

    fn normal(line: &str) -> (String, bool) {
        (line.into(), false)
    }

    #[test]
    fn only_a_bare_carriage_return_marks_a_replaceable_update() {
        let reader = io::BufReader::with_capacity(1, Cursor::new(b"a\r\nb\r\r\nc 5%\rd\n"));
        assert_eq!(
            flagged(reader),
            [normal("a"), normal("b"), update("c 5%"), normal("d")]
        );
    }

    #[test]
    fn a_flood_of_updates_is_throttled_but_keeps_the_final_one() {
        let updates: String = (0..=5000).map(|step| format!("{step}\r")).collect();
        for (tail, after) in [("", None), ("done\r\n", Some(normal("done")))] {
            let mut lines = flagged(Cursor::new(format!("{updates}{tail}")));
            if let Some(after) = after {
                assert_eq!(lines.pop(), Some(after));
            }
            assert!(lines.len() < 100, "{} updates emitted", lines.len());
            assert_eq!(lines.last(), Some(&update("5000")));
        }
    }

    #[test]
    fn throttle_emits_one_update_per_interval_and_flushes_before_a_normal_line() {
        let mut lines = Vec::new();
        let mut emit = |line: String, replace: bool| lines.push((line, replace));
        let mut throttle = ProgressThrottle::default();
        let start = Instant::now();
        for (millis, line, replace) in [
            (0, "1", true),
            (10, "2", true),
            (99, "3", true),
            (100, "4", true),
            (150, "5", true),
            (160, "warning", false),
            (170, "6", true),
        ] {
            let now = start + Duration::from_millis(millis);
            throttle.push(line.into(), replace, now, &mut emit);
        }
        throttle.flush(&mut emit);
        assert_eq!(
            lines,
            [
                update("1"),
                update("4"),
                update("5"),
                normal("warning"),
                update("6")
            ]
        );
    }

    #[test]
    fn windows_create_help_does_not_discard_later_setup_output() {
        // Windows cp1252 emits 0x97 for the em dash in create-only CLI help.
        // It must not close the pipe before setup's download and finish lines.
        let output = b"Server created\nAlphaGSM \x97 create, set up, start\r\nDownloading server\nSetup complete\n";
        let mut lines = Vec::new();
        read_output_lines(Cursor::new(output), |line, _| lines.push(line)).unwrap();
        assert_eq!(
            lines,
            [
                "Server created",
                "AlphaGSM \u{fffd} create, set up, start",
                "Downloading server",
                "Setup complete"
            ]
        );
    }
}
