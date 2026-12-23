# One stop, held by every tool

Evidence and patches for the change that makes a stop said to one tool of a company hold in all of them.
Not for merge: this folder only carries files between repositories.

- `TRUE-TABLE.md`: who may get what, from which tool, on which day. Written by hand before any run.
- `COUNT.md`: letters after a stop, bills and codes, calls and questions, for each of four runs.
- `LETTERS.md`: every mail that left in each run, from the mail stand-in's records.
- `patches.tar.xz.b85`: one patch for each of the six sister tools, as text.

All people and companies are made up. No mail left the machine: mail and card were stand-ins at the network edge.

## Unpack and apply

```sh
python3 -c 'import base64,sys;sys.stdout.buffer.write(base64.b85decode(sys.stdin.read().replace("\n","")))' < patches.tar.xz.b85 | tar -xJ
```

Then in a clone of the tool, on the base below: `git am run-<tool>.patch`.

| Patch | Base | SHA-256 of the patch |
| --- | --- | --- |
| `run-orbit.patch` | `7bdeae4d0c032637cce519797b8993993bbe700f` | `41d50e1a4a84c430d6a026932dbd9ec4857ce4317345d37ec188e06463a67ebe` |
| `run-buoy.patch` | `06ffd77c2367618b4b2886dd399c2bef22b90f0f` | `0bdb222e3c5c684fc546b74945d26655b7ee43605bf48fe431833ef70247eb25` |
| `run-penny.patch` | `98ca2e020cddfd6433fd8e852a91a86b382987af` | `b21c4a81ac378eee79878aaec36da1da248217d5355ae72678bef1b85803898b` |
| `run-platter.patch` | `5a1daafe4465259eb2f4d1695389e49b7411d315` | `5c943d92b53c1843b24b8f7ad8136b4aee2ddc6c6c12182b6800ead9b4c2324a` |
| `run-dial.patch` | `a0baaf81e53120972653a51460bfc841b285acb0` | `39dc400aefb26497365608d2d92b03d3c88f8c9f0e8217a99b3b131bf0ab5fb4` |
| `run-stall.patch` | `00bebfab932a9b58cef472a5988bb4816fb68b65` | `26468ad5a489a3b1efa0abff91c299e1eb497b0f137019121526ade8f690640a` |
