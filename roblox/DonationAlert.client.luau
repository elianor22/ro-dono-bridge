--!strict
-- Shows donation alerts one at a time. Place in StarterPlayer > StarterPlayerScripts.

local Players = game:GetService("Players")
local ReplicatedStorage = game:GetService("ReplicatedStorage")
local TweenService = game:GetService("TweenService")

local SHOW_SECONDS = 6
local SLIDE = TweenInfo.new(0.35, Enum.EasingStyle.Quad, Enum.EasingDirection.Out)
local VISIBLE_POSITION = UDim2.new(0.5, 0, 0, 12)
local HIDDEN_POSITION = UDim2.new(0.5, 0, 0, -240)

type Alert = {
	donorName: string,
	amount: number,
	currency: string,
	message: string,
}

local gui = Instance.new("ScreenGui")
gui.Name = "DonationAlert"
gui.ResetOnSpawn = false
gui.DisplayOrder = 10
gui.Enabled = false

local card = Instance.new("Frame")
card.Name = "Card"
card.AnchorPoint = Vector2.new(0.5, 0)
card.Position = HIDDEN_POSITION
card.Size = UDim2.new(1, -24, 0, 0)
card.AutomaticSize = Enum.AutomaticSize.Y
card.BackgroundColor3 = Color3.fromRGB(20, 20, 19)
card.BorderSizePixel = 0
card.Parent = gui

local maxSize = Instance.new("UISizeConstraint")
maxSize.MaxSize = Vector2.new(380, math.huge)
maxSize.Parent = card

local corner = Instance.new("UICorner")
corner.CornerRadius = UDim.new(0, 12)
corner.Parent = card

local padding = Instance.new("UIPadding")
padding.PaddingTop = UDim.new(0, 14)
padding.PaddingBottom = UDim.new(0, 14)
padding.PaddingLeft = UDim.new(0, 18)
padding.PaddingRight = UDim.new(0, 18)
padding.Parent = card

local layout = Instance.new("UIListLayout")
layout.Padding = UDim.new(0, 4)
layout.SortOrder = Enum.SortOrder.LayoutOrder
layout.Parent = card

local function addLabel(name: string, order: number, textSize: number, font: Enum.Font, color: Color3): TextLabel
	local label = Instance.new("TextLabel")
	label.Name = name
	label.LayoutOrder = order
	label.Size = UDim2.fromScale(1, 0)
	label.AutomaticSize = Enum.AutomaticSize.Y
	label.BackgroundTransparency = 1
	label.Font = font
	label.TextSize = textSize
	label.TextColor3 = color
	label.TextWrapped = true
	label.TextXAlignment = Enum.TextXAlignment.Left
	label.Parent = card
	return label
end

local titleLabel = addLabel("Title", 1, 16, Enum.Font.GothamMedium, Color3.fromRGB(246, 245, 242))
local amountLabel = addLabel("Amount", 2, 24, Enum.Font.GothamBold, Color3.fromRGB(110, 231, 183))
local messageLabel = addLabel("Message", 3, 16, Enum.Font.Gotham, Color3.fromRGB(212, 210, 204))

gui.Parent = Players.LocalPlayer:WaitForChild("PlayerGui")

-- 1500000 -> "Rp 1.500.000"
local function formatAmount(amount: number, currency: string): string
	local digits = string.reverse(string.format("%.0f", amount))
	local grouped = string.reverse((string.gsub(digits, "(%d%d%d)", "%1.")))
	grouped = string.gsub(grouped, "^%.", "")
	return `{if currency == "IDR" then "Rp" else currency} {grouped}`
end

local function slideTo(position: UDim2)
	local tween = TweenService:Create(card, SLIDE, { Position = position })
	tween:Play()
	tween.Completed:Wait()
end

local queue: { Alert } = {}
local showing = false

local function showNext()
	showing = true
	while #queue > 0 do
		local alert = table.remove(queue, 1) :: Alert
		titleLabel.Text = `{alert.donorName} berdonasi`
		amountLabel.Text = formatAmount(alert.amount, alert.currency)
		messageLabel.Text = alert.message
		messageLabel.Visible = alert.message ~= ""
		gui.Enabled = true
		slideTo(VISIBLE_POSITION)
		task.wait(SHOW_SECONDS)
		slideTo(HIDDEN_POSITION)
		gui.Enabled = false
	end
	showing = false
end

local donationReceived = ReplicatedStorage:WaitForChild("DonationReceived") :: RemoteEvent
donationReceived.OnClientEvent:Connect(function(alert: Alert)
	table.insert(queue, alert)
	if not showing then
		showNext()
	end
end)
