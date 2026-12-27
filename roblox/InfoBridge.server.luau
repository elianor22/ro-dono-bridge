--!strict
-- Place in ServerScriptService.
--
-- Setup: allow HTTP requests, set PUBLIC_URL, and add the key from the dashboard (Pengaturan > Buat key)
-- as the secret below.

local HttpService = game:GetService("HttpService")
local MessagingService = game:GetService("MessagingService")
local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local RunService = game:GetService("RunService")
local TextService = game:GetService("TextService")

local PUBLIC_URL = "https://your-bridge.example.com"
local STUDIO_URL = "http://localhost:3000" -- The bridge running on this computer.
local SECRET_NAME = "ro_dono_bridge_key"
local TOPIC = "Info" -- Must match ROBLOX_MESSAGING_TOPIC.
local POLL_INTERVAL = 10
local ACK_INTERVAL = 2
-- Limits of the bridge API.
local MAX_ACK_BATCH = 50
local MAX_POLL_PLAYERS = 100

type Info = {
	id: string,
	username: string,
	amount: number,
	currency: string,
	message: string,
}

local bridgeUrl = if RunService:IsStudio() then STUDIO_URL else PUBLIC_URL
local shown: { [string]: boolean } = {}
local pendingAcks: { [string]: boolean } = {}

local infoReceived = Instance.new("RemoteEvent")
infoReceived.Name = "InfoReceived"
infoReceived.Parent = ReplicatedStorage

local hasSecret, secret = pcall(function()
	return HttpService:GetSecret(SECRET_NAME)
end)
if not hasSecret then
	error(`[InfoBridge] Secret "{SECRET_NAME}" not found. In Studio, add it under Experience Settings > Security > Local Secrets`)
end
local authorization = secret:AddPrefix("Bearer ")

local function request(method: string, path: string, body: string?): any
	local ok, result = pcall(function(): any
		local response = HttpService:RequestAsync({
			Url = bridgeUrl .. path,
			Method = method :: any,
			Headers = {
				["authorization"] = authorization,
				["content-type"] = "application/json",
			} :: any,
			Body = body,
		})
		if not response.Success then
			error(`HTTP {response.StatusCode}`)
		end
		return HttpService:JSONDecode(response.Body)
	end)
	if not ok then
		warn(`[InfoBridge] {method} {path} failed: {result}`)
		return nil
	end
	return result
end

-- Players still loading would miss the alert, so they do not count yet.
local function getReadyPlayers(): { Player }
	local ready: { Player } = {}
	for _, player in Players:GetPlayers() do
		if player.Presence == Enum.PlayerPresence.Connected then
			table.insert(ready, player)
		end
	end
	return ready
end

-- Must stay equivalent to playerPatterns() in the bridge.
local function findInfoPlayer(info: Info): Player?
	local names: { [string]: boolean } = {}
	names[string.gsub(string.lower(info.username), "^@", "")] = true
	for name in string.gmatch(string.lower(info.message), "@([%w_]+)") do
		names[name] = true
	end
	for _, player in getReadyPlayers() do
		if names[string.lower(player.Name)] then
			return player
		end
	end
	return nil
end

-- Returns an empty string when filtering fails: unfiltered text must never be shown.
local function filterMessage(message: string, player: Player): string
	if message == "" then
		return ""
	end
	local ok, filtered = pcall(function()
		return TextService:FilterStringAsync(message, player.UserId):GetNonChatStringForBroadcastAsync()
	end)
	return if ok then filtered else ""
end

-- Shows the info if its player is here. Otherwise it is left for the server that player is on.
local function deliver(info: Info)
	local player = findInfoPlayer(info)
	if not player then
		return
	end
	if not shown[info.id] then
		shown[info.id] = true
		infoReceived:FireAllClients({
			-- The player's own name needs no filtering.
			username = player.DisplayName,
			amount = info.amount,
			currency = info.currency,
			message = filterMessage(info.message, player),
		})
	end
	pendingAcks[info.id] = true
end

-- Ids stay pending until the bridge confirms them, so a failed request is retried on the next flush.
local function flushAcks()
	local ids: { string } = {}
	for id in pendingAcks do
		table.insert(ids, id)
		if #ids == MAX_ACK_BATCH then
			break
		end
	end
	if #ids == 0 then
		return
	end
	if request("POST", "/api/roblox/ack", HttpService:JSONEncode({ ids = ids })) then
		for _, id in ids do
			pendingAcks[id] = nil
		end
	end
end

local function isInfo(value: any): boolean
	return type(value) == "table"
		and type(value.id) == "string"
		and #value.id <= 160
		and string.match(value.id, "^[%l%d_-]+:%S+$") ~= nil
		and type(value.username) == "string"
		and type(value.amount) == "number"
		and type(value.currency) == "string"
		and type(value.message) == "string"
end

local function onMessage(message: { Data: any, Sent: number })
	local ok, info = pcall(function(): any
		return HttpService:JSONDecode(message.Data)
	end)
	if ok and isInfo(info) then
		deliver(info)
	else
		warn("[InfoBridge] Ignored malformed message")
	end
end

local function pollOnce()
	local names: { string } = {}
	for _, player in getReadyPlayers() do
		if string.match(player.Name, "^[%w_]+$") then
			table.insert(names, player.Name)
		end
	end
	for first = 1, #names, MAX_POLL_PLAYERS do
		local last = math.min(first + MAX_POLL_PLAYERS - 1, #names)
		local result = request("GET", `/api/roblox/poll?players={table.concat(names, ",", first, last)}`)
		if result then
			for _, info in result.info do
				deliver(info)
			end
		end
	end
end

-- MessagingService only works on live servers; Studio tests rely on polling.
if not RunService:IsStudio() then
	task.spawn(function()
		while true do
			local ok, err = pcall(function()
				MessagingService:SubscribeAsync(TOPIC, onMessage)
			end)
			if ok then
				break
			end
			warn(`[InfoBridge] Subscribe failed, retrying: {err}`)
			task.wait(5)
		end
	end)
end

task.spawn(function()
	while true do
		task.wait(ACK_INTERVAL)
		flushAcks()
	end
end)
game:BindToClose(flushAcks)

while true do
	pollOnce()
	task.wait(POLL_INTERVAL)
end
