--!strict
-- Receives donations from ro-dono-bridge. Place in ServerScriptService.
--
-- Only the server where the donor is playing shows an alert. The donor is recognized by their Roblox
-- username, given as the donor name or as "@username" in the message. Every server receives the
-- MessagingService push, but servers without that player ignore it.
--
-- The push can be missed, so each server also polls for donations of its own players. Those stay in
-- the bridge until a server confirms them, so a donor who joins later still gets their alert.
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
local TOPIC = "Donation" -- Must match ROBLOX_MESSAGING_TOPIC.
local POLL_INTERVAL = 10
local ACK_INTERVAL = 2
-- Limits of the bridge API.
local MAX_ACK_BATCH = 50
local MAX_POLL_PLAYERS = 100

type Donation = {
	id: string,
	donorName: string,
	amount: number,
	currency: string,
	message: string,
}

local bridgeUrl = if RunService:IsStudio() then STUDIO_URL else PUBLIC_URL
local shown: { [string]: boolean } = {}
local pendingAcks: { [string]: boolean } = {}

local donationReceived = Instance.new("RemoteEvent")
donationReceived.Name = "DonationReceived"
donationReceived.Parent = ReplicatedStorage

local hasSecret, secret = pcall(function()
	return HttpService:GetSecret(SECRET_NAME)
end)
if not hasSecret then
	error(`[DonationBridge] Secret "{SECRET_NAME}" not found. In Studio, add it under Experience Settings > Security > Local Secrets`)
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
		warn(`[DonationBridge] {method} {path} failed: {result}`)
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
local function findDonor(donation: Donation): Player?
	local names: { [string]: boolean } = {}
	names[string.gsub(string.lower(donation.donorName), "^@", "")] = true
	for name in string.gmatch(string.lower(donation.message), "@([%w_]+)") do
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
local function filterMessage(message: string, donor: Player): string
	if message == "" then
		return ""
	end
	local ok, filtered = pcall(function()
		return TextService:FilterStringAsync(message, donor.UserId):GetNonChatStringForBroadcastAsync()
	end)
	return if ok then filtered else ""
end

-- Shows the donation if its donor is here. Otherwise it is left for the donor's own server.
local function deliver(donation: Donation)
	local donor = findDonor(donation)
	if not donor then
		return
	end
	if not shown[donation.id] then
		shown[donation.id] = true
		donationReceived:FireAllClients({
			-- The player's own name needs no filtering, unlike the name typed on the donation site.
			donorName = donor.DisplayName,
			amount = donation.amount,
			currency = donation.currency,
			message = filterMessage(donation.message, donor),
		})
	end
	pendingAcks[donation.id] = true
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

local function isDonation(value: any): boolean
	return type(value) == "table"
		and type(value.id) == "string"
		and #value.id <= 160
		and string.match(value.id, "^[%l%d_-]+:%S+$") ~= nil
		and type(value.donorName) == "string"
		and type(value.amount) == "number"
		and type(value.currency) == "string"
		and type(value.message) == "string"
end

local function onMessage(message: { Data: any, Sent: number })
	local ok, donation = pcall(function(): any
		return HttpService:JSONDecode(message.Data)
	end)
	if ok and isDonation(donation) then
		deliver(donation)
	else
		warn("[DonationBridge] Ignored malformed message")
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
			for _, donation in result.donations do
				deliver(donation)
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
			warn(`[DonationBridge] Subscribe failed, retrying: {err}`)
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
