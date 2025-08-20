import express from 'express'
import http from 'http'
import { Server } from 'socket.io'
import cors from 'cors'
import { v4 as uuidv4 } from 'uuid'
import fs from 'fs'
import path from 'path'

const app = express()
app.use(cors())
app.use(express.json())

// server static files
app.use(express.static('public'))

// Health
app.get('/health', (_req, res) => res.json({ status: 'ok' }))

// Tracking file path
const TRACK_PATH = path.join(process.cwd(), '..', 'db', 'meeting-tracking.json')

function readTracking() {
	try {
		const raw = fs.readFileSync(TRACK_PATH, 'utf8')
		return JSON.parse(raw)
	} catch (e) {
		return { meetings: {}, lastUpdated: null }
	}
}

function writeTracking(mutator) {
	const data = readTracking()
	mutator(data)
	data.lastUpdated = new Date().toISOString()
	try {
		fs.writeFileSync(TRACK_PATH, JSON.stringify(data, null, 2))
	} catch (e) {
		console.error('Failed to write tracking file', e)
	}
}

// Create room (host)
app.post('/api/create-room', (req, res) => {
	const roomId = uuidv4()
	rooms[roomId] = {
		hostSocketId: null,
		participants: new Set(),
		created: Date.now(),
	}
	writeTracking((data) => {
		data.meetings[roomId] = {
			roomId,
			host: null, // fill on host join
			participants: [],
			created: new Date().toISOString(),
			ended: null,
			lastActivity: new Date().toISOString(),
		}
	})
	res.json({ roomId })
})

// Metrics endpoint: summary of active meetings
app.get('/api/meetings', (_req, res) => {
	const data = readTracking()
	const active = Object.values(data.meetings).filter((m) => !m.ended)
	res.json({
		totalActive: active.length,
		active,
		lastUpdated: data.lastUpdated,
	})
})

const server = http.createServer(app)
const io = new Server(server, { cors: { origin: '*' } })

// In-memory room tracking
const rooms = {} // roomId -> { hostSocketId, participants:Set }

io.on('connection', (socket) => {
	socket.on('join-room', ({ roomId, displayName, isHost }) => {
		if (!rooms[roomId]) {
			socket.emit('error-message', 'Room not found')
			return
		}
		if (isHost) {
			rooms[roomId].hostSocketId = socket.id
			socket.join(roomId)
			writeTracking((data) => {
				const m = data.meetings[roomId]
				if (m) {
					m.host = {
						socketId: socket.id,
						name: displayName || 'Host',
						joined: new Date().toISOString(),
					}
					m.lastActivity = new Date().toISOString()
				}
			})
		} else {
			socket.join(roomId)
			rooms[roomId].participants.add(socket.id)
			writeTracking((data) => {
				const m = data.meetings[roomId]
				if (m) {
					m.participants.push({
						socketId: socket.id,
						name: displayName || 'Guest',
						joined: new Date().toISOString(),
						left: null,
					})
					m.lastActivity = new Date().toISOString()
				}
			})
		}
		socket.data.roomId = roomId
		socket.data.displayName = displayName || 'Guest'
		socket.data.isHost = !!isHost

		// Notify others
		socket.to(roomId).emit('participant-joined', {
			id: socket.id,
			displayName: socket.data.displayName,
		})

		// Send existing members to new participant
		const peers = [...io.sockets.adapter.rooms.get(roomId)]
			.filter((id) => id !== socket.id)
			.map((id) => {
				const s = io.sockets.sockets.get(id)
				return { id, displayName: s?.data.displayName, isHost: s?.data.isHost }
			})
		socket.emit('peers', peers)
	})

	// WebRTC signaling
	socket.on('webrtc-offer', ({ to, description }) => {
		io.to(to).emit('webrtc-offer', { from: socket.id, description })
	})
	socket.on('webrtc-answer', ({ to, description }) => {
		io.to(to).emit('webrtc-answer', { from: socket.id, description })
	})
	socket.on('webrtc-ice-candidate', ({ to, candidate }) => {
		io.to(to).emit('webrtc-ice-candidate', { from: socket.id, candidate })
	})

	// Chat
	socket.on('chat-message', (text) => {
		const roomId = socket.data.roomId
		if (!roomId) return
		io.to(roomId).emit('chat-message', {
			id: socket.id,
			displayName: socket.data.displayName,
			text,
			ts: Date.now(),
		})
	})

	// Mute / media control broadcast
	socket.on('media-state', (state) => {
		const roomId = socket.data.roomId
		if (!roomId) return
		socket.to(roomId).emit('media-state', { id: socket.id, state })
	})

	socket.on('disconnect', () => {
		const { roomId } = socket.data
		if (!roomId) return
		const room = rooms[roomId]
		if (!room) return
		room.participants.delete(socket.id)
		if (room.hostSocketId === socket.id) {
			// End room
			io.to(roomId).emit('room-ended')
			writeTracking((data) => {
				const m = data.meetings[roomId]
				if (m && !m.ended) {
					m.ended = new Date().toISOString()
					m.lastActivity = new Date().toISOString()
				}
			})
			delete rooms[roomId]
		} else {
			socket.to(roomId).emit('participant-left', { id: socket.id })
			writeTracking((data) => {
				const m = data.meetings[roomId]
				if (m) {
					const participant = m.participants.find(
						(p) => p.socketId === socket.id
					)
					if (participant && !participant.left)
						participant.left = new Date().toISOString()
					m.lastActivity = new Date().toISOString()
				}
			})
		}
	})
})

const PORT = process.env.PORT || 4000
server.listen(PORT, () => {
	console.log(`Signaling server listening on :${PORT}`)
})
