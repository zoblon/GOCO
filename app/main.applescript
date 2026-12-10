-- GOCO launcher applet.
-- Starts the bundled Node.js server (it hands itself over to launchd and the
-- first process exits right away) and opens the web UI in the default browser.
-- Keep the port in sync with PORT in src/goco-standalone.js.
on run
	set appPath to POSIX path of (path to me)
	set nodeBin to appPath & "Contents/Resources/node"
	set serverScript to appPath & "Contents/Resources/Scripts/goco-standalone.js"
	do shell script (quoted form of nodeBin) & " " & (quoted form of serverScript) & " >/dev/null 2>&1 &"
	-- Open the browser once the server answers. A hung service is replaced by the
	-- launcher first, which can take a few seconds.
	repeat 20 times
		try
			do shell script "/usr/bin/curl -s -o /dev/null -m 1 http://127.0.0.1:3457/"
			exit repeat
		end try
		delay 0.5
	end repeat
	open location "http://localhost:3457"
end run
