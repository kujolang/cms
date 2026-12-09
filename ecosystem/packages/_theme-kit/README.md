# First-party theme runtime

This internal support directory covers the common published-entry transport,
bounded HTTP server, same-origin discovery, safe HTML helpers, local demo
import, and package build. Individual themes own their visual templates,
styles, content models, tests and licenses. Their source ZIPs bundle the exact
runtime files needed to run them from a separate directory. The intake never
executes these files inside CMS.

Editorial and Dispatch are the current consumers. Each theme can use and ship
a different public runtime. Keep shared changes compatible with previously
built theme sources or release a new package version with the change.
