import { describe, expect, it } from 'vitest';
import { review } from '../src/engine/attack.js';
import { applyFix, canFix } from '../src/engine/fix.js';

const SETUP = `
local Players = game:GetService("Players")
local Remotes = game:GetService("ReplicatedStorage"):WaitForChild("Remotes")
local store = game:GetService("DataStoreService"):GetDataStore("Saves")
local TextService = game:GetService("TextService")
local ITEMS = { Sword = { Price = 100 }, Shield = { Price = 250 } }
local ALLOWED = { Music = true, Effects = true }
local ADMINS = { [1] = true }
local MAX_REACH, COOLDOWN = 15, 1
local lastUse = {}
local sessions = {}
Players.PlayerAdded:Connect(function(player)
	sessions[player] = { Coins = 0, Inventory = {}, Settings = {} }
end)
`;

/** Rules broken by a handler. It receives the player and whatever "params" says. */
function rules(params: string, body: string, setup = SETUP): string[] {
  const source = `${setup}\nRemotes.Action.OnServerEvent:Connect(function(player${params && `, ${params}`})\n${body}\nend)`;
  const { handlers, problems } = review([{ path: 'game.server.luau', source }]);
  expect(problems).toEqual([]);
  expect(handlers).toHaveLength(1);
  return handlers[0]!.findings.map(({ rule }) => rule).sort();
}

const NUMBER = (name: string) => `if type(${name}) ~= "number" or ${name} % 1 ~= 0 or ${name} < 1 or ${name} > 100 then return end\n`;
const REST = 'if os.clock() - (lastUse[player] or 0) < COOLDOWN then return end\nlastUse[player] = os.clock()\n';

const BUY = `local data, item = sessions[player], ITEMS[name]
if not data or not item then return end
local cost = item.Price * quantity
if data.Coins < cost then return end
data.Coins -= cost
data.Inventory[name] = (data.Inventory[name] or 0) + quantity`;

/** Each hole, and the same code with the hole closed. */
const CASES: [rule: string, params: string, broken: string, fixed: string][] = [
  ['negative', 'name, quantity', BUY, NUMBER('quantity') + BUY],
  ['amount', 'amount', 'player.leaderstats.Coins.Value += amount', 'if type(amount) ~= "number" then return end'],
  ['amount', 'score', 'player.leaderstats.Score.Value = score', `${REST}player.leaderstats.Score.Value += 1`],
  ['amount', 'amount', 'sessions[player].Coins = sessions[player].Coins + math.max(0, amount)', `${REST}sessions[player].Coins += 5`],
  ['nan', 'amount', 'if amount < 0 or amount > 50 then return end\nsessions[player].Coins += math.clamp(amount, 0, 50)',
    `${REST}if amount ~= amount or amount < 0 or amount > 50 then return end\nsessions[player].Coins += amount`],
  ['damage', 'target, damage', `if (player.Character.HumanoidRootPart.Position - target.HumanoidRootPart.Position).Magnitude > MAX_REACH then return end
target.Humanoid:TakeDamage(damage)`,
    `if (player.Character.HumanoidRootPart.Position - target.HumanoidRootPart.Position).Magnitude > MAX_REACH then return end
target.Humanoid:TakeDamage(20)`],
  ['range', 'target', 'target.Humanoid:TakeDamage(20)',
    `local distance = (player.Character.HumanoidRootPart.Position - target.HumanoidRootPart.Position).Magnitude
if distance > MAX_REACH then return end
target.Humanoid:TakeDamage(20)`],
  ['range', 'target, position', `if (position - target.HumanoidRootPart.Position).Magnitude > MAX_REACH then return end
target.Humanoid:TakeDamage(20)`,
    `if (player.Character.PrimaryPart.Position - target.HumanoidRootPart.Position).Magnitude > MAX_REACH then return end
target.Humanoid:TakeDamage(20)`],
  ['target-destroy', 'part', 'if typeof(part) ~= "Instance" or not part:IsA("BasePart") then return end\npart:Destroy()',
    'if typeof(part) ~= "Instance" or not part:IsDescendantOf(workspace.Pickups) then return end\npart:Destroy()'],
  ['target-kick', 'target', 'target:Kick("bye")', 'if not ADMINS[player.UserId] then return end\ntarget:Kick("bye")'],
  ['target-edit', 'door', 'door.Transparency = 1', 'if door:GetAttribute("Owner") ~= player.UserId then return end\ndoor.Transparency = 1'],
  ['freeze', 'count', 'for i = 1, count do Instance.new("Part").Parent = workspace end',
    `${NUMBER('count')}for i = 1, count do Instance.new("Part").Parent = workspace end`],
  ['freeze', 'count', 'while count > 0 do count -= 1 end', `${NUMBER('count')}while count > 0 do count -= 1 end`],
  ['field', 'key, value', 'sessions[player][key] = value', 'if not ALLOWED[key] or type(value) ~= "boolean" then return end\nsessions[player].Settings[key] = value'],
  ['save', 'key', 'store:SetAsync(key, sessions[player])', 'store:SetAsync("Player_" .. player.UserId, sessions[player])'],
  ['code', 'source', 'loadstring(source)()', 'print(source)'],
  ['url', 'address', 'game:GetService("HttpService"):GetAsync(address)', 'game:GetService("HttpService"):GetAsync("https://example.com")'],
  ['broadcast', 'text', 'Remotes.Chat:FireAllClients(player.Name .. ": " .. text)',
    'local result = TextService:FilterStringAsync(text, player.UserId)\nRemotes.Chat:FireAllClients(result:GetNonChatStringForBroadcastAsync())'],
  ['store', 'name', 'table.insert(sessions[player].Inventory, name)',
    'local data, item = sessions[player], ITEMS[name]\nif not item or data.Coins < item.Price then return end\ndata.Coins -= item.Price\ntable.insert(data.Inventory, name)'],
  ['farm', '', 'sessions[player].Coins += 50', `${REST}sessions[player].Coins += 50`],
  ['unpaid', 'name', `local data, item = sessions[player], ITEMS[name]
if not item then return end
data.Coins -= item.Price
table.insert(data.Inventory, name)`,
    `local data, item = sessions[player], ITEMS[name]
if not item or data.Coins < item.Price then return end
data.Coins -= item.Price
table.insert(data.Inventory, name)`],
  ['race', 'name', `local data, item = sessions[player], ITEMS[name]
if not item or data.Coins < item.Price then return end
store:SetAsync("log", name)
data.Coins -= item.Price`, `local data, item = sessions[player], ITEMS[name]
if not item or data.Coins < item.Price then return end
data.Coins -= item.Price
store:SetAsync("log", name)`],
  ['race', '', `local last = store:GetAsync(player.UserId) or 0
if os.time() - last < 86400 then return end
player.leaderstats.Coins.Value += 500
store:SetAsync(player.UserId, os.time())`,
    `if (lastUse[player] or 0) > os.clock() - 5 then return end
lastUse[player] = os.clock()
local last = store:GetAsync(player.UserId) or 0
if os.time() - last < 86400 then return end
player.leaderstats.Coins.Value += 500
store:SetAsync(player.UserId, os.time())`],
  ['race', '', `local last = store:GetAsync("Daily_" .. player.UserId) or 0
if os.time() - last < 86400 then return end
sessions[player].Coins += 100
store:SetAsync("Daily_" .. player.UserId, os.time())`,
    `local data = sessions[player]
if os.time() - (data.LastDaily or 0) < 86400 then return end
data.LastDaily = os.time()
data.Coins += 100
store:SetAsync("Player_" .. player.UserId, data)`],
];

describe('holes', () => {
  it.each(CASES)('%s (%s)', (rule, params, broken, fixed) => {
    expect(rules(params, broken)).toContain(rule);
    expect(rules(params, fixed)).toEqual([]);
  });
});

describe('suggested checks', () => {
  const wrap = (params: string, body: string) => `${SETUP}\nRemotes.Action.OnServerEvent:Connect(function(player${params && `, ${params}`})\n${body}\nend)`;

  it('use the names of the function they go in', () => {
    const suggested = (handler: string) => {
      const source = `${SETUP}\nRemotes.Action.OnServerEvent:Connect(${handler})`;
      const [report] = review([{ path: 'game.server.luau', source }]).handlers;
      expect(report!.findings).toHaveLength(1);
      return report!.findings[0]!.code;
    };
    expect(suggested('function(plr)\nplr.leaderstats.Coins.Value += 50\nend')).toContain('lastUse[plr.UserId] = os.clock()');
    expect(suggested('function(plr, ...)\nlocal n = ...\nfor i = 1, n do print(i) end\nend')).toBeNull();
  });

  it('close the hole they were suggested for', () => {
    const closed: string[] = [];
    for (const [, params, broken] of CASES) {
      const source = wrap(params, broken);
      const [handler] = review([{ path: 'game.server.luau', source }]).handlers;
      for (const finding of handler!.findings.filter(canFix)) {
        const after = review([{ path: 'game.server.luau', source: applyFix(source, handler!, finding) }]);
        expect(after.problems).toEqual([]);
        expect(after.handlers[0]!.findings.map(({ rule }) => rule)).not.toContain(finding.rule);
        closed.push(finding.rule);
      }
    }
    expect([...new Set(closed)].sort()).toEqual(['farm', 'field', 'freeze', 'nan', 'negative', 'target-kick']);
  });
});

describe('what is not a hole', () => {
  it('accepts code behind a role the attacker does not have', () => {
    expect(rules('amount', 'if player:GetRankInGroup(1) < 200 then return end\nplayer.leaderstats.Coins.Value += amount')).toEqual([]);
    expect(rules('amount', 'if not isAdmin(player) then return end\nplayer.leaderstats.Coins.Value += amount')).toEqual([]);
    expect(rules('amount', 'if not game:GetService("RunService"):IsStudio() then return end\nplayer.leaderstats.Coins.Value += amount')).toEqual([]);
  });

  it('does not take lost health for a payment', () => {
    expect(rules('', 'player.leaderstats.Rebirths.Value += 1\nplayer.Character.Humanoid.Health -= 100')).toEqual(['farm']);
  });

  it('accepts a sale limited by what the player has', () => {
    expect(rules('name, quantity', `${NUMBER('quantity')}local data = sessions[player]
if not ITEMS[name] or (data.Inventory[name] or 0) < quantity then return end
data.Inventory[name] -= quantity
data.Coins += ITEMS[name].Price * quantity`)).toEqual([]);
  });

  it('does not blame the wait for what does not depend on it', () => {
    // The loop pays many times, but a second message does not start another one.
    expect(rules('', `if lastUse[player] then return end
lastUse[player] = true
task.spawn(function()
while lastUse[player] do
player.leaderstats.Coins.Value += 10
task.wait(1)
end
end)`)).not.toContain('race');
    expect(rules('', 'player.leaderstats.Stage.Value += 1\ntask.wait()\nprint("done")')).not.toContain('race');
  });

  it('accepts a reward that can be taken once', () => {
    expect(rules('', 'local data = sessions[player]\nif data.Claimed then return end\ndata.Claimed = true\ndata.Coins += 50')).toEqual([]);
  });

  it('accepts selling something that is gone after the sale', () => {
    expect(rules('name', 'local car = player.Cars:FindFirstChild(name)\nif not car then return end\nplayer.leaderstats.Cash.Value += car.Cost.Value\ncar:Destroy()')).toEqual([]);
  });

  it('accepts selling something that leaves the saved data', () => {
    expect(rules('slot', `if type(slot) ~= "number" or slot % 1 ~= 0 or slot < 1 or slot > 9 then return end
local data = store:GetAsync("Player_" .. player.UserId)
local pet = data.Pets[slot]
if pet == nil then return end
data.Pets[slot] = nil
data.Coins += 40`)).toEqual([]);
  });

  it('accepts a reward for each day', () => {
    expect(rules('', `local today = os.date("!%Y-%m-%d")
if player:GetAttribute("LastDaily") == today then return end
player:SetAttribute("LastDaily", today)
sessions[player].Coins += 50`)).toEqual([]);
  });

  it('does not invent a price in neither gems nor coins', () => {
    expect(rules('', `local item = store:GetAsync("Offer")
local data = sessions[player]
if item.Currency == "Gems" then
	if data.Gems < item.Price then return end
	data.Gems -= item.Price
elseif item.Currency == "Coins" then
	if data.Coins < item.Price then return end
	data.Coins -= item.Price
end
data.Tickets += 1`)).toEqual([]);
  });

  it('accepts changing one of the things in a folder, found by its name', () => {
    expect(rules('name, on', 'local setting = player.Settings:FindFirstChild(name)\nif setting and type(on) == "boolean" then setting.Value = on end')).toEqual([]);
  });

  it('does not judge a value checked by code it cannot see', () => {
    expect(rules('amount', 'if not Guard.isAmount(amount) then return end\nplayer.leaderstats.Coins.Value += amount')).toEqual([]);
  });

  it('accepts a loop that waits', () => {
    expect(rules('count', 'for i = 1, count do task.wait(1) end')).toEqual([]);
  });
});

describe('finding the handlers', () => {
  const remotes = (...files: [string, string][]) =>
    review(files.map(([path, source]) => ({ path, source }))).handlers.map(({ remote, findings }) => [remote, findings.map(({ rule }) => rule)]);

  it('follows a module into another file', () => {
    expect(remotes(
      ['src/server/Main.server.luau', 'local Bank = require(script.Parent.Bank)\ngame.ReplicatedStorage.Pay.OnServerEvent:Connect(function(player, amount) Bank.pay(player, amount) end)'],
      ['src/server/Bank.luau', 'local Bank = {}\nfunction Bank.pay(player, amount) player.leaderstats.Cash.Value += amount end\nreturn Bank'],
    )).toEqual([['Pay', ['amount']]]);
  });

  it('gets inside a Start that nothing calls', () => {
    expect(remotes(['Shop.luau', `local Shop = {}
Shop.__index = Shop
function Shop:give(player, amount) player.leaderstats.Gems.Value += amount end
function Shop:Start()
	if self.ready then return end
	for _, name in { "Give" } do
		self.remote.OnServerEvent:Connect(function(player, amount) self:give(player, amount) end)
	end
end
return Shop`])).toEqual([['remote', ['amount']]]);
  });

  it('knows RemoteFunction, Knit and network libraries', () => {
    expect(remotes(['a.server.luau', 'game.ReplicatedStorage.Trade.OnServerInvoke = function(player, coins) player.leaderstats.Coins.Value += coins end'])).toEqual([['Trade', ['amount']]]);
    expect(remotes(['b.luau', 'local S = Knit.CreateService({ Name = "S", Client = {} })\nfunction S.Client:Give(player, coins) player.leaderstats.Coins.Value += coins end\nreturn S'])).toEqual([['Give', ['amount']]]);
    expect(remotes(['c.server.luau', 'Network.on("Give", function(player, coins) player.leaderstats.Coins.Value += coins end)'])).toEqual([['Give', ['amount']]]);
  });

  it('leaves out a script that only runs in Studio', () => {
    const cheat = 'game.R.Cheat.OnServerEvent:Connect(function(player, amount) player.leaderstats.Coins.Value += amount end)';
    expect(remotes(['cheat.server.luau', `assert(game:GetService("RunService"):IsStudio(), "only in Studio")\n${cheat}`])).toEqual([]);
    expect(remotes(['cheats.luau', `local C = {}\nfunction C.Init()\nif not game:GetService("RunService"):IsStudio() then return end\n${cheat}\nend\nreturn C`])).toEqual([]);
    expect(remotes(['cheat.server.luau', `if not game:GetService("RunService"):IsStudio() then return end\n${cheat}`])).toEqual([]);
  });

  it('gives the same answer every time', () => {
    const files = [{ path: 'a.server.luau', source: `${SETUP}Remotes.Buy.OnServerEvent:Connect(function(player, name, quantity)\n${BUY}\nend)` }];
    expect(review(files)).toEqual(review(files));
  });

  it('reports a file it cannot read and goes on with the others', () => {
    const report = review([{ path: 'bad.luau', source: 'local = 1' }, { path: 'ok.server.luau', source: 'game.R.A.OnServerEvent:Connect(function() end)' }]);
    expect(report.problems).toEqual([{ path: 'bad.luau', line: 1, message: 'Expected a name, found "=".' }]);
    expect(report.handlers).toHaveLength(1);
  });

  it('survives code made to break it', () => {
    const deep = `${'('.repeat(5000)}1${')'.repeat(5000)}`;
    expect(review([{ path: 'a.luau', source: `local x = ${deep}` }]).problems).toHaveLength(1);
    const loops = 'while true do end\nlocal function f() return f() end\nf()\n';
    expect(remotes(['a.server.luau', `${loops}game.R.A.OnServerEvent:Connect(function(player, n) while true do end end)`])).toEqual([['A', []]]);
    expect(remotes(['a.server.luau', 'game.R.A.OnServerEvent:Connect(function(player, __proto__, constructor) player[__proto__] = constructor end)'])[0]![0]).toBe('A');
  });
});
