use std::io::{self, BufRead};

/// Emit each line as soon as it ends. A carriage return ends a line too, so
/// download progress redrawn in place arrives live; `\r\n` is a single break.
pub(crate) fn read_output_lines(
    mut reader: impl BufRead,
    mut emit: impl FnMut(String),
) -> io::Result<()> {
    // External tools can use a Windows code page instead of UTF-8. Keep
    // draining their pipe: dropping it on a decoding error breaks setup.
    let text = |bytes: &[u8]| String::from_utf8_lossy(bytes).into_owned();
    let mut line = Vec::new();
    // Set after a carriage return has emitted a line, so its `\n` adds nothing.
    let mut ended_by_return = false;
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
                b'\r' if !line.is_empty() => {
                    emit(text(&line));
                    line.clear();
                    ended_by_return = true;
                }
                b'\r' => {}
                b'\n' => {
                    if !ended_by_return {
                        emit(text(&line));
                        line.clear();
                    }
                    ended_by_return = false;
                }
                _ => {
                    line.push(byte);
                    ended_by_return = false;
                }
            }
        }
        let used = buffer.len();
        reader.consume(used);
    }
    if !line.is_empty() {
        emit(text(&line));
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
            |line| lines.push(line),
        )
        .unwrap();
        assert_eq!(lines, ["Server created", "AlphaGSM — setup", "", "last"]);
    }

    fn lines_of(reader: impl BufRead) -> Vec<String> {
        let mut lines = Vec::new();
        read_output_lines(reader, |line| lines.push(line)).unwrap();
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
    fn carriage_return_update_is_emitted_before_the_next_byte_arrives() {
        struct Stalls(bool);
        impl io::Read for Stalls {
            fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
                if std::mem::replace(&mut self.0, true) {
                    return Err(io::Error::new(io::ErrorKind::BrokenPipe, "stalled"));
                }
                buffer[..3].copy_from_slice(b"5%\r");
                Ok(3)
            }
        }
        let mut lines = Vec::new();
        let result = read_output_lines(io::BufReader::new(Stalls(false)), |line| lines.push(line));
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

    #[test]
    fn windows_create_help_does_not_discard_later_setup_output() {
        // Windows cp1252 emits 0x97 for the em dash in create-only CLI help.
        // It must not close the pipe before setup's download and finish lines.
        let output = b"Server created\nAlphaGSM \x97 create, set up, start\r\nDownloading server\nSetup complete\n";
        let mut lines = Vec::new();
        read_output_lines(Cursor::new(output), |line| lines.push(line)).unwrap();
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
