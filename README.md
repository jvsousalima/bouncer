# Bouncer

Finds the RemoteEvents that an exploiter could abuse in a Roblox game, **and proves it by running the attack**. Give it your server code. It sends each remote the messages a cheater would send, and shows which ones got through and what they changed.

**Live:** https://bouncer-luau.vercel.app, in English and in [Brazilian Portuguese](https://bouncer-luau.vercel.app/?lang=pt)

![The shop example. The message BuyItem:FireServer("Sword", -1000) takes the coins from 100 to 100,100](docs/preview.jpg)

```lua
Remotes.BuyItem.OnServerEvent:Connect(function(player, itemName, quantity)
	local cost = ITEMS[itemName].Price * quantity
	if data.Coins < cost then return end
	data.Coins -= cost
```

This checks the balance and still pays the player: with `-1000`, the cost is negative. Bouncer finds it because it ran it, not because it knows this line.

## On pull requests

```yaml
# .github/workflows/bouncer.yml
on: pull_request
permissions:
  contents: read
  pull-requests: write
jobs:
  bouncer:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v6
        with:
          fetch-depth: 0
      - uses: jvsousalima/bouncer@v1
```

It reviews the code before and after the pull request and comments only on what the pull request opens. When a check of one or two lines closes the hole, the comment brings it as a suggestion that can be accepted with a click. It does not repeat a comment at each push.

| Input | Default | |
| --- | --- | --- |
| `path` | `.` | Folder with the Luau code |
| `fail` | `true` | Mark the check as failed when someone gets through |
| `token` | the job's token | Used to comment |

In pull requests from forks, where the token cannot comment, the lines are marked in the check instead.

## On your computer

```sh
npm install
npm run check -- path/to/your/game
npm run dev
```

`npm run check` prints the report in the terminal. `npm run dev` opens the page at http://localhost:5175.

## What it looks for

| | |
| --- | --- |
| Negative amounts | A price times `-1000` is a payment |
| NaN | `0/0` gets past every comparison, and a health or balance of NaN never recovers |
| Values picked by the player | Rewards, damage, the name of the field to change |
| Free rewards | A remote that gives something each time it is called |
| Two messages at once | The second arrives while the first waits for a DataStore |
| Purchases without a balance check | The balance goes below zero |
| Freezes | A loop that runs as many times as the message says |
| Targets picked by the player | Destroying, kicking or changing whatever they point at |
| Hits from any distance | Or a distance measured from a position that the message brought |
| Saves, addresses and code | `SetAsync`, `RequestAsync` and `loadstring` with text from the message |
| Text without the filter | Repeated to other players |

## How it works

1. **Reads Luau** with its own parser, including types, `continue`, compound assignment and text with `{expressions}`.
2. **Starts the server** in a simulated game: services, instances, `require`, metatables, `task`, DataStores that wait. Files are placed in the game from the Rojo project, when there is one.
3. **Finds the functions** connected to `OnServerEvent` and `OnServerInvoke`, including inside modules, wrappers and `Start` methods.
4. **Attacks each one.** Arguments start with no type and become something as the code uses them. Compared with a table of items, an argument becomes one of its keys. Multiplied, it becomes a negative number, a huge one or NaN. Each choice is a path, and paths that reach new lines go first.
5. **Judges what changed**, then undoes it. Messages that change something get sent ten times in the same instant, and again in the middle of any wait.

Because the code runs, a check counts for what it does. `quantity > 0`, `math.clamp`, a validation module or a table of allowed names all work without Bouncer knowing about them, and one that forgets NaN is still a hole.

## How it was tested

**In Roblox Studio.** I put the examples from the page in a real place and sent the messages from a real client:

| Message | Predicted | In Studio |
| --- | --- | --- |
| `BuyItem:FireServer("Sword", -1000)` | Coins from 100 to 100,100 | 100,100 |
| `BuyItem:FireServer("Sword", 0/0)` | Coins become NaN | `nan` |
| `Punch:FireServer(target, 0/0)` | Health becomes NaN and stays there | `nan`, also after 25 damage |
| `Kick:FireServer(target)`, which measures the distance | Holds | Refused from far away |
| `PickUp:FireServer(workspace.Wall)` | The wall is destroyed | Destroyed |
| `FinishLevel:FireServer()` ten times | Ten rewards | 500 coins |
| `ClaimDaily:FireServer()` twice | Two daily rewards | 1,000 coins, with a stand-in for the DataStore that takes 0.1 s |

**Against false alarms.** I ran it on more than 100 public projects, with almost 700 remotes, and compared what it reported with the code. Each false alarm I found became a fix and a test.

**Against itself.** The tests include each kind of hole with and without its check, and apply each suggested check to confirm that it closes the hole. The action runs against a real git history and a fake GitHub.

## What it does not do

- It only sees what is in the files. Scripts and values that live inside the place file are treated as unknown.
- It looks for trust in the client, not for every bug. A price that is too low is not its business.
- An unknown value can hide a check, or a hole. Finding nothing is a good sign, not a guarantee.

## Code

| Folder | Contents |
| --- | --- |
| `src/luau/` | Lexer and parser |
| `src/engine/` | Simulated game, interpreter, attacks and rules |
| `src/page/` | The page, with no framework. The engine runs in a worker, and the page is not allowed to connect anywhere |
| `src/action/` | The GitHub Action, bundled into `action/index.js` by `npm run bundle` |

```sh
npm test
```

MIT license.
