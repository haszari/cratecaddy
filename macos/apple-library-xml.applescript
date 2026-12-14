-- Read the Music library as iTunes-style XML using Music's export command.
-- The destination is passed through argv so paths never need interpolation.

on run argv
  set destination to POSIX file (item 1 of argv)
  tell application "Music"
    export library playlist 1 as XML to destination
  end tell
end run
