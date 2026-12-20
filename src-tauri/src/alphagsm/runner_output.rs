use std::io::{self, BufRead};

pub(crate) fn read_output_lines(
    mut reader: impl BufRead,
    mut emit: impl FnMut(String),
) -> io::Result<()> {
    let mut bytes = Vec::new();
    loop {
        bytes.clear();
        if reader.read_until(b'\n', &mut bytes)? == 0 {
            return Ok(());
        }
        if bytes.last() == Some(&b'\n') {
            bytes.pop();
            if bytes.last() == Some(&b'\r') {
                bytes.pop();
            }
        }
        // External tools can use a Windows code page instead of UTF-8. Keep
        // draining their pipe: dropping it on a decoding error breaks setup.
        emit(String::from_utf8_lossy(&bytes).into_owned());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    #[test]
    fn forwards_utf8_lines_and_preserves_an_unterminated_carriage_return() {
        let mut lines = Vec::new();
        read_output_lines(
            Cursor::new("Server created\r\nAlphaGSM — setup\n\nlast\r"),
            |line| lines.push(line),
        )
        .unwrap();
        assert_eq!(lines, ["Server created", "AlphaGSM — setup", "", "last\r"]);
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
