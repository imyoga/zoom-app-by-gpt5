const signalingURL =
	location.hostname === 'localhost'
		? 'http://localhost:4000'
		: `http://${location.hostname}:4000`
const socket = io(signalingURL, { autoConnect: true })

// UI elements
const landing = document.getElementById('landing')
const meeting = document.getElementById('meeting')
const createRoomBtn = document.getElementById('createRoomBtn')
const displayNameInput = document.getElementById('displayName')
const joinRoomBtn = document.getElementById('joinRoomBtn')
const joinRoomIdInput = document.getElementById('joinRoomId')
const joinNameInput = document.getElementById('joinName')
const roomLabel = document.getElementById('roomLabel')
const videosEl = document.getElementById('videos')
const videoTemplate = document.getElementById('videoTemplate')
const toggleAudioBtn = document.getElementById('toggleAudio')
const toggleVideoBtn = document.getElementById('toggleVideo')
const shareScreenBtn = document.getElementById('shareScreen')
const leaveBtn = document.getElementById('leaveBtn')
const chatForm = document.getElementById('chatForm')
const chatInput = document.getElementById('chatInput')
const chatMessages = document.getElementById('chatMessages')
const participantsEl = document.getElementById('participants')

// State
let localStream // camera/mic
let screenStream // screen share
let roomId
let isHost = false
let peers = new Map() // socketId -> { pc, stream, elements }
let audioEnabled = true
let videoEnabled = true

// Helpers
function uuid() {
	return URL.createObjectURL(new Blob()).split('/').pop()
}

function addMessage({ displayName, text, ts }) {
	const div = document.createElement('div')
	div.className = 'msg'
	const time = new Date(ts).toLocaleTimeString()
	div.innerHTML = `<span class="name">${displayName}</span><span class="text">${text}</span> <span class="time" style="opacity:.5;font-size:.65rem">${time}</span>`
	chatMessages.appendChild(div)
	chatMessages.scrollTop = chatMessages.scrollHeight
}

function renderParticipants() {
	participantsEl.innerHTML = '<strong>Participants</strong><br>'
	;[...peers.values()].forEach((p) => {
		participantsEl.innerHTML += `<div class='p'>${p.displayName}${
			p.isHost ? ' (Host)' : ''
		}</div>`
	})
}

function createVideoEl(id, displayName) {
	const clone = videoTemplate.content.firstElementChild.cloneNode(true)
	clone.dataset.id = id
	clone.querySelector('.name').textContent = displayName
	videosEl.appendChild(clone)
	return clone
}

function getVideoEl(id) {
	return videosEl.querySelector(`.peer[data-id='${id}'] video`)
}
function getPeerContainer(id) {
	return videosEl.querySelector(`.peer[data-id='${id}']`)
}

async function initLocalMedia() {
	localStream = await navigator.mediaDevices.getUserMedia({
		video: true,
		audio: true,
	})
	const el = createVideoEl('local', '(You)')
	const video = el.querySelector('video')
	video.muted = true
	video.srcObject = localStream
}

function setupPeerConnection(peerId, displayName, isRemoteHost) {
	const pc = new RTCPeerConnection({
		iceServers: [{ urls: 'stun:stun.l.google.com:19302' }],
	})

	// Add local tracks
	localStream.getTracks().forEach((t) => pc.addTrack(t, localStream))
	if (screenStream)
		screenStream.getTracks().forEach((t) => pc.addTrack(t, screenStream))

	const container = createVideoEl(peerId, displayName)
	const videoEl = container.querySelector('video')

	pc.ontrack = (e) => {
		// Merge multiple streams (camera+screen) by selecting first for now
		if (!videoEl.srcObject) videoEl.srcObject = e.streams[0]
	}
	pc.onicecandidate = (e) => {
		if (e.candidate)
			socket.emit('webrtc-ice-candidate', {
				to: peerId,
				candidate: e.candidate,
			})
	}

	pc.onconnectionstatechange = () => {
		if (['failed', 'disconnected', 'closed'].includes(pc.connectionState)) {
			removePeer(peerId)
		}
	}

	peers.set(peerId, { pc, displayName, isHost: isRemoteHost })
	renderParticipants()
	return pc
}

function removePeer(id) {
	const info = peers.get(id)
	if (info) {
		info.pc.close()
		peers.delete(id)
	}
	const container = getPeerContainer(id)
	if (container) container.remove()
	renderParticipants()
}

async function callPeer(peerId) {
	const peer = peers.get(peerId)
	if (!peer) return
	const pc = peer.pc
	const offer = await pc.createOffer()
	await pc.setLocalDescription(offer)
	socket.emit('webrtc-offer', { to: peerId, description: pc.localDescription })
}

// Socket events
socket.on('connect', () => console.log('Connected to signaling'))

socket.on('peers', async (existing) => {
	// create PCs and call each
	for (const p of existing) {
		if (!peers.has(p.id)) {
			setupPeerConnection(p.id, p.displayName, p.isHost)
		}
	}
	// Initiate offers sequentially to reduce glare
	for (const p of existing) await callPeer(p.id)
})

socket.on('participant-joined', ({ id, displayName, isHost: rHost }) => {
	if (!peers.has(id)) {
		setupPeerConnection(id, displayName, rHost)
		// We are new? they'll call us; if we are host maybe call them
		setTimeout(() => callPeer(id), 200)
	}
})

socket.on('participant-left', ({ id }) => removePeer(id))

socket.on('room-ended', () => {
	alert('Host ended the meeting.')
	location.reload()
})

socket.on('webrtc-offer', async ({ from, description }) => {
	if (!peers.has(from)) return // should exist
	const pc = peers.get(from).pc
	await pc.setRemoteDescription(description)
	const answer = await pc.createAnswer()
	await pc.setLocalDescription(answer)
	socket.emit('webrtc-answer', { to: from, description: pc.localDescription })
})

socket.on('webrtc-answer', async ({ from, description }) => {
	const peer = peers.get(from)
	if (!peer) return
	await peer.pc.setRemoteDescription(description)
})

socket.on('webrtc-ice-candidate', async ({ from, candidate }) => {
	const peer = peers.get(from)
	if (!peer || !candidate) return
	try {
		await peer.pc.addIceCandidate(candidate)
	} catch (err) {
		console.warn('ICE add failed', err)
	}
})

socket.on('chat-message', (msg) => addMessage(msg))

socket.on('media-state', ({ id, state }) => {
	const container = getPeerContainer(id)
	if (!container) return
	const indicators = container.querySelector('.indicators')
	indicators.innerHTML = ''
	if (state.audio === false)
		indicators.innerHTML += '<span class="muted-indicator">🔇</span>'
	if (state.video === false) container.classList.add('video-off')
	else container.classList.remove('video-off')
})

// UI handlers
createRoomBtn.onclick = async () => {
	const displayName = displayNameInput.value.trim() || 'Host'
	const resp = await fetch(`${signalingURL}/api/create-room`, {
		method: 'POST',
	})
	const data = await resp.json()
	roomId = data.roomId
	isHost = true
	startMeeting(displayName)
}

joinRoomBtn.onclick = async () => {
	const rn = joinRoomIdInput.value.trim()
	if (!rn) return alert('Enter room ID')
	roomId = rn
	const displayName = joinNameInput.value.trim() || 'Guest'
	isHost = false
	startMeeting(displayName)
}

async function startMeeting(displayName) {
	await initLocalMedia()
	landing.classList.add('hidden')
	meeting.classList.remove('hidden')
	roomLabel.textContent = `Room: ${roomId}`
	socket.emit('join-room', { roomId, displayName, isHost })
	peers.set(socket.id || 'self', { displayName: '(You)', isHost, pc: null })
	renderParticipants()
}

// Toggle audio/video
toggleAudioBtn.onclick = () => {
	audioEnabled = !audioEnabled
	localStream.getAudioTracks().forEach((t) => (t.enabled = audioEnabled))
	toggleAudioBtn.textContent = audioEnabled ? 'Mute' : 'Unmute'
	broadcastMediaState()
}

toggleVideoBtn.onclick = () => {
	videoEnabled = !videoEnabled
	localStream.getVideoTracks().forEach((t) => (t.enabled = videoEnabled))
	toggleVideoBtn.textContent = videoEnabled ? 'Video Off' : 'Video On'
	broadcastMediaState()
}

shareScreenBtn.onclick = async () => {
	if (screenStream) {
		// stop existing
		screenStream.getTracks().forEach((t) => t.stop())
		screenStream = null
		shareScreenBtn.textContent = 'Share Screen'
		replaceTracks()
		return
	}
	try {
		screenStream = await navigator.mediaDevices.getDisplayMedia({
			video: true,
			audio: false,
		})
		shareScreenBtn.textContent = 'Stop Share'
		replaceTracks()
		screenStream.getVideoTracks()[0].addEventListener('ended', () => {
			screenStream = null
			shareScreenBtn.textContent = 'Share Screen'
			replaceTracks()
		})
	} catch (err) {
		console.error(err)
	}
}

function replaceTracks() {
	peers.forEach((p) => {
		if (!p.pc) return // skip self
		const senders = p.pc.getSenders()
		const camTrack = localStream.getVideoTracks()[0]
		const screenTrack = screenStream?.getVideoTracks()[0]
		// prefer screen if active
		const trackToUse = screenTrack || camTrack
		const videoSender = senders.find((s) => s.track && s.track.kind === 'video')
		if (videoSender && trackToUse && videoSender.track !== trackToUse) {
			videoSender.replaceTrack(trackToUse)
		}
	})
}

leaveBtn.onclick = () => {
	peers.forEach((p) => p.pc && p.pc.close())
	socket.disconnect()
	location.reload()
}

chatForm.onsubmit = (e) => {
	e.preventDefault()
	const text = chatInput.value.trim()
	if (!text) return
	socket.emit('chat-message', text)
	chatInput.value = ''
}

// Speaking indicator (simple volume based)
let analyser, dataArray
function setupSpeakingDetection() {
	const ctx = new AudioContext()
	const src = ctx.createMediaStreamSource(localStream)
	analyser = ctx.createAnalyser()
	analyser.fftSize = 256
	dataArray = new Uint8Array(analyser.frequencyBinCount)
	src.connect(analyser)
	requestAnimationFrame(checkSpeaking)
}

function checkSpeaking() {
	if (analyser) {
		analyser.getByteFrequencyData(dataArray)
		const avg = dataArray.reduce((a, b) => a + b, 0) / dataArray.length
		const meContainer = getPeerContainer('local')
		if (meContainer) {
			if (avg > 25 && audioEnabled) meContainer.classList.add('speaking')
			else meContainer.classList.remove('speaking')
		}
	}
	requestAnimationFrame(checkSpeaking)
}

// Query string join
;(function detectRoomFromQuery() {
	const params = new URLSearchParams(location.search)
	const rid = params.get('room')
	if (rid) {
		joinRoomIdInput.value = rid
	}
})()

window.addEventListener('load', () => {
	if (navigator.mediaDevices) {
		// pre-warm permissions optional
	}
})

// After local media is ready, set up speaking detection
const originalInitLocalMedia = initLocalMedia
initLocalMedia = async function () {
	await originalInitLocalMedia()
	setupSpeakingDetection()
}

function broadcastMediaState() {
	socket.emit('media-state', { audio: audioEnabled, video: videoEnabled })
}
