export interface Example {
  /** In English and in Portuguese. */
  name: [string, string];
  source: string;
}

const SHOP = `local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Remotes = ReplicatedStorage:WaitForChild("Remotes")

local ITEMS = {
	Potion = { Price = 25 },
	Sword = { Price = 100 },
}

local sessions = {}

Players.PlayerAdded:Connect(function(player)
	sessions[player] = { Coins = 100, Items = {} }
end)

Remotes.BuyItem.OnServerEvent:Connect(function(player, itemName, quantity)
	local data = sessions[player]
	local item = ITEMS[itemName]
	if not data or not item then return end

	local cost = item.Price * quantity
	if data.Coins < cost then return end

	data.Coins -= cost
	data.Items[itemName] = (data.Items[itemName] or 0) + quantity
end)

Remotes.SellItem.OnServerEvent:Connect(function(player, itemName)
	local data = sessions[player]
	local item = ITEMS[itemName]
	if not data or not item then return end
	if (data.Items[itemName] or 0) < 1 then return end

	data.Items[itemName] -= 1
	data.Coins += item.Price / 2
end)
`;

const COMBAT = `local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Remotes = ReplicatedStorage:WaitForChild("Remotes")

local MAX_REACH = 14

Remotes.Punch.OnServerEvent:Connect(function(player, target, damage)
	local humanoid = target:FindFirstChild("Humanoid")
	if not humanoid then return end
	if damage > 25 then return end

	humanoid:TakeDamage(damage)
end)

Remotes.Kick.OnServerEvent:Connect(function(player, target)
	local root = player.Character and player.Character.PrimaryPart
	local other = target:FindFirstChild("HumanoidRootPart")
	if not root or not other then return end
	if (root.Position - other.Position).Magnitude > MAX_REACH then return end

	target.Humanoid:TakeDamage(15)
end)

Remotes.PickUp.OnServerEvent:Connect(function(player, part)
	if typeof(part) ~= "Instance" or not part:IsA("BasePart") then return end
	part:Destroy()
	player.leaderstats.Coins.Value += 5
end)
`;

const REWARDS = `local DataStoreService = game:GetService("DataStoreService")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Remotes = ReplicatedStorage:WaitForChild("Remotes")
local daily = DataStoreService:GetDataStore("Daily")

local DAY = 24 * 60 * 60

Remotes.FinishLevel.OnServerEvent:Connect(function(player)
	player.leaderstats.Coins.Value += 50
end)

Remotes.ClaimDaily.OnServerEvent:Connect(function(player)
	local last = daily:GetAsync(player.UserId) or 0
	if os.time() - last < DAY then return end

	player.leaderstats.Coins.Value += 500
	daily:SetAsync(player.UserId, os.time())
end)

Remotes.OpenBoxes.OnServerEvent:Connect(function(player, count)
	for i = 1, count do
		local box = ReplicatedStorage.Box:Clone()
		box.Parent = workspace
	end
end)
`;

const GUARDED = `local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local Remotes = ReplicatedStorage:WaitForChild("Remotes")

local ITEMS = {
	Potion = { Price = 25 },
	Sword = { Price = 100 },
}

local sessions = {}

Players.PlayerAdded:Connect(function(player)
	sessions[player] = { Coins = 100, Items = {} }
end)

local function isAmount(value, most)
	return type(value) == "number" and value % 1 == 0 and value >= 1 and value <= most
end

Remotes.BuyItem.OnServerEvent:Connect(function(player, itemName, quantity)
	if type(itemName) ~= "string" or not isAmount(quantity, 99) then return end

	local data = sessions[player]
	local item = ITEMS[itemName]
	if not data or not item then return end

	local cost = item.Price * quantity
	if data.Coins < cost then return end

	data.Coins -= cost
	data.Items[itemName] = (data.Items[itemName] or 0) + quantity
end)
`;

export const EXAMPLES: Example[] = [
  { name: ['Shop', 'Loja'], source: SHOP },
  { name: ['Combat', 'Combate'], source: COMBAT },
  { name: ['Rewards', 'Recompensas'], source: REWARDS },
  { name: ['Safe shop', 'Loja segura'], source: GUARDED },
];
