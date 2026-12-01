import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import DUT from '@/cloud/devices/SDH_WT4103_US'
import AABBDevice from '@/cloud/devices/aabb_device'
import type { Metadata } from '@/cloud/thinq'
import { MockHAConnection, MockThinq2Device, buf, hex } from '@/tests/helpers/mocks'

const MODEL_ID = 'SDH_WT4103_US'
const DEVICE_ID = 'test-dryer-id'
const META: Metadata = { modelId: MODEL_ID, modelName: MODEL_ID, swVersion: '1.0.0' }

// All frames below are the dryer's own, captured bridged on 2026-11-30, each with the LG cloud's
// decoding of it noted.

// Power-on: INITIAL, no course, drum light on
const POWER_ON = buf(
    'AAFF340A0066008542000100EC00540000000000000000000000000000010000000004000000800000000007000000050000000000000000000000000000000000000000000001000000000004000000802000008007000000050000000000000000008134BB',
)
// Normal on the dial: dryLevel IRON, ecoHybrid NORMAL ("Energy Saver"), 100 min, detectLoad on
const NORMAL_SELECTED = buf(
    'AAFF340A006600855C000100EC0054000000000000000000000000000100000000000400000080200000800700000005000000000000000000000302000007000000006400000100000000000407000080200004800700000005000000000000000000B477BB',
)
// Wrinkle Care chosen on the panel, after dry level Very and Dry Mode Normal: WRINKLECARE_ON
const WRINKLE_CARE_ON = buf(
    'AAFF340A0066008587000100EC0054000503000007000000006400000100000000000407000080000004800700000005000000000000000000000503000007000000006400000100000000000407000080080004800700000005000000000000000000F21CBB',
)
// Bedding on the dial: no dry level, ecoHybrid TURBO ("Normal"), 190 min
const BEDDING_SELECTED = buf(
    'AAFF340A0066008635000100EC00540000000000000000000000000001000000000E040000008020000080070000000500000000000000000000000300000400000000BE000001000002000E04040000802000008007000000050000000000000000009240BB',
)
// Dry Time started from the panel at 35 min: DRYING, remoteStart on
const DRYING = buf(
    'AAFF340A00660085D2000100EC005400000200001500000000230023010000020000041500008000000080070000000500000000000000000000000200001500000000230023070100020000041500008000004080070000000500000000000000000054C6BB',
)
// ...paused from the app: PAUSE, door still locked, drum light on, 32 min left
const PAUSED = buf(
    'AAFF340A0066008616000100EC00540000020000150000000020002307010002000904150000800000418007000000050000000000000000000000020000150000000020002303070002000E04150000802000418007000000050000000000000000009782BB',
)
// ...powered off from the app: POWEROFF, remoteStart off, door still locked for a moment
const POWER_OFF = buf(
    'AAFF340A0066008621000100EC00540000020000150000000020002303070002000E04150000802000418007000000050000000000000000000000000000000000000000000000030000000E040000008000000180070000000500000000000000000021FFBB',
)
// Normal started from the app: DETECTING, door locked, remote start and load detect on
const DETECTING = buf(
    'AAFF340A0066008667000100EC00540000030000120000000041000001000003000E0412000080200041800700000005000000000000000000000302000007000000006400640E01000000000407000080000045800700000005000000000000000000ADE8BB',
)
// "Send to Dryer" with Towels: course DOWNLOAD, cloudCourse TOWELS, base TOWELS (0x02), program 0x87
const TOWELS_LOADED = buf(
    'AAFF340A00660086E9000100EC00540000000000000000000000000001000000000004000000802000008007000000050000000000000000000000020000FF000000006400000100000000000402000080200004800700008705000000000000000000C23EBB',
)
// "Send to Dryer" with Air Dry: cloudCourse AIRDRY, ecoHybrid NO_ECOHYBRID, 60 min
const AIR_DRY_LOADED = buf(
    'AAFF340A0066008711000100EC00540000020000FF0000000032000001000002000004080000802000008007000081050000000000000000000000000000FF000000003C0000010000050000040D000080200000800700008505000000000000000000FDE0BB',
)

// Not from the dryer: its Standby record with only byte 15 set to 0x14, sent to the cloud as a probe
// (2026-11-30). The cloud decoded it as ERROR_F1.
const ERROR_F1_PROBE = buf(
    'AAFF340A003C00980E000100EB002A0000000000000000000000000001001400000004000000802000008007000000050000000000000000004731BB',
)

// The dryer's answer to the status request F0ED1121010000001800: a single-record eb envelope, Standby
// with Economic Dry loaded
const STATUS_REPLY = buf(
    'AAFF340A003C008794000100EB002A0003020000FF000000006400000100000000000407000080000004800700007005000000000000000000CBB3BB',
)

// The end of a 30-minute Dry Time (2026-11-30): END after Cooling, energy 0x00f5, which the LG app
// reported as 245 Wh
const DRY_TIME_END = buf(
    'AAFF340A006600905F000100EC00540000020002150000000001001E0408000700F504150000802000018007000069050000000000000000000000020002150000000001001E0408000700F5041500008020000080070000690500000000000000000093D0BB',
)
// ...and the dryer powering itself off half a minute later, the energy still at 0x00f5
const DRY_TIME_AUTO_OFF = buf(
    'AAFF340A0066009068000100EC00540000020002150000000001001E0408000700F50415000080200000800700006905000000000000000000000000000200000000000000000004000000F5040000008000000080070000690500000000000000000013F7BB',
)

// Commands the LG app sent through the bridge.
const APP_POWER_ON = 'AA0DF0E5000201FF010201C7BB'
const APP_POWER_OFF = 'AA0DF0E5000201FF010200C4BB'
const APP_PAUSE = 'AA0DF0E5000201FF010302C1BB'
// Start of Normal with dry level Very and Dry Mode Normal chosen in the app
const APP_START_NORMAL_VERY = 'AA1FF0E5000201FF090A071F031E0534003F000F007000007F0000030121BB'
// Start of Normal (its defaults: Normal dry level, Energy Saver) from the app with a 3-hour Delay
// Start (2026-11-30): field 7f carries the delay as 00 B4, 180 minutes
const APP_START_NORMAL_DELAYED = 'AA1FF0E5000201FF090A071F021E0334003F000F007000007F00B4030170BB'
// The dryer's answer to it: state Delay Set, with the 180 minutes at bytes 7..8 and Normal's 100
const NORMAL_DELAY_SET = buf(
    'AAFF340A006600998E000100EC00540000000002000000000000000001000000000004000000802000418007000069050000000000000000000003020002070000B4006400640A0100000000040700008000004D800700006905000000000000000000B3DFBB',
)
// Start of Dry Time with 50 minutes punched in, from the app
const APP_START_DRY_TIME_50 = 'AA1FF0E5000201FF090A151F021E0034003F000F007000327F00000301FBBB'
// "Send to Dryer" for each programme with its defaults; these load it without starting it
const APP_SEND: Record<string, string> = {
    Towels: 'AA23F0E5000201FF0B16870B800AFF0C021F021E0034003F000F007000007F0000CBBB',
    'Rainy Days': 'AA23F0E5000201FF0B16690B800AFF0C0E1F031E0034003F000F007000007F0000D8BB',
    'Easy Ironing': 'AA23F0E5000201FF0B166E0B800AFF0C071F031E0134003F000F007000007F0000D9BB',
    'Super Dry': 'AA23F0E5000201FF0B166F0B800AFF0C071F031E0534003F000F007000007F0000C4BB',
    'Minimize Wrinkles': 'AA23F0E5000201FF0B16720B800AFF0C071F031E0334003F000F017000007F0000C6BB',
    'Shoes / Fabric Doll': 'AA23F0E5000201FF0B16730B800AFF0C0C1F021E0034003F000F007000007F0000C1BB',
    'Power Dry': 'AA23F0E5000201FF0B16820B800AFF0C101F031E0034003F000F007000007F0000FDBB',
    Lingerie: 'AA23F0E5000201FF0B166D0B800AFF0C0A1F031E0334003F000F007000007F0000C5BB',
    Sportswear: 'AA23F0E5000201FF0B16810B800AFF0C081F021E0034003F000F007000007F0000CBBB',
    'Air Dry': 'AA23F0E5000201FF0B16850B800AFF0C0D1F001E0034003F000F007000007F0000F0BB',
    'Drum Care': 'AA23F0E5000201FF0B16990B800AFF0C131F031E0034003F000F007000007F000097BB',
    'Rack Dry': 'AA23F0E5000201FF0B168C0B800AFF0C0C1F021E0034003F000F007000007F0000F8BB',
    Blanket: 'AA23F0E5000201FF0B16670B800AFF0C041F031E0034003F000F007000007F0000D4BB',
    'Blanket Refresh': 'AA23F0E5000201FF0B16680B800AFF0C011F031E0034003F000F007000007F00002ABB',
    'Single Garments': 'AA23F0E5000201FF0B166A0B800AFF0C0E1F031E0034003F000F007000007F0000DBBB',
    'Big Size Item': 'AA23F0E5000201FF0B16710B800AFF0C041F031E0034003F000F007000007F0000DEBB',
    'Full Size Load': 'AA23F0E5000201FF0B16750B800AFF0C071F031E0534003F000F007000007F0000C2BB',
    Wool: 'AA23F0E5000201FF0B168F0B800AFF0C0B1F021E0034003F000F007000007F0000FABB',
    Deodorization: 'AA23F0E5000201FF0B166B0B800AFF0C011F031E0034003F000F007000007F0000D7BB',
    'Economic Dry': 'AA23F0E5000201FF0B16700B800AFF0C071F021E0334003F000F007000007F0000DABB',
}

// A command's (field, value) pairs, keyed by field, so commands can be compared field by field
function commandFields(frame: string) {
    const body = buf(frame).subarray(2, -2) // strip AA <len> ... <crc> BB
    const fields = new Map<number, string>()
    for (let i = 7; i < body.length; ) {
        const width = body[i] === 0x7f || body[i] === 0x70 ? 2 : 1 // 70 and 7f take two bytes
        fields.set(body[i], hex(body.subarray(i + 1, i + 1 + width)))
        i += 1 + width
    }
    return fields
}

function makeDevice() {
    const ha = new MockHAConnection()
    const thinq = new MockThinq2Device(DEVICE_ID, META)
    const dev = new DUT(ha.asConnection(), thinq, META)
    return { ha, thinq, dev, props: () => ha.devices[DEVICE_ID].properties }
}

describe(MODEL_ID, () => {
    describe('notifications and door', () => {
        // Captured 2026-11-30: as a Normal cycle ended
        const CYCLE_COMPLETE = buf('AA0934720000000CBB')
        // with Remote Start turned off
        const REMOTE_START_OFF = buf('AA09347200C80074BB')
        // Captured 2026-11-30 with the dryer switched off: log records 10 0b 01 05 10 ... <01 | 00>
        const DOOR_OPENED = buf('AAFF340A0025009D93000101030013100B0105100000008300000000000000040001FF1ABB')
        const DOOR_CLOSED = buf('AAFF340A0025009D96000101030013100B0105100000008400000000000000050000CC11BB')

        test('the end of a cycle is an event', () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', CYCLE_COMPLETE)
            assert.deepEqual(JSON.parse(props().notification as string), { event_type: 'cycle_complete' })
        })

        test('Remote Start changes are not events', () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', REMOTE_START_OFF)
            assert.equal(props().notification, undefined)
        })

        test('opening and closing the door is reported, with the dryer off', () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', DOOR_OPENED)
            assert.equal(props().door, 'ON')
            thinq.emit('data', DOOR_CLOSED)
            assert.equal(props().door, 'OFF')
        })
    })

    test('power-on is reported as Standby with no course', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', POWER_ON)
        assert.equal(props().power, 'ON')
        assert.equal(props().status, 'Standby')
        assert.equal(props().course, 'Not selected')
        assert.equal(props().door_lock, 'ON', "unlocked: HA's lock class reads ON as unlocked")
    })

    test('a status envelope is acked by its sequence number', () => {
        const { thinq } = makeDevice()
        thinq.resetRecorder()
        thinq.emit('data', POWER_ON) // sequence 0x8542
        const acks = thinq.sent.filter((m) => m.cmd === 'ack').map((m) => m.data)
        assert.deepEqual(acks, [hex(AABBDevice.frame(buf('f0000a048542')))])
    })

    test('a course on the dial reports its defaults', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', NORMAL_SELECTED)
        assert.equal(props().course, 'Normal')
        assert.equal(props().dry_level, 'Normal')
        assert.equal(props().energy_mode, 'Energy Saver')
        assert.equal(props().remaining_time, 100)

        thinq.emit('data', BEDDING_SELECTED)
        assert.equal(props().course, 'Bedding')
        assert.equal(props().dry_level, 'Not selected')
        assert.equal(props().energy_mode, 'Normal')
        assert.equal(props().remaining_time, 190)
    })

    test('dry level, dry mode and Wrinkle Care follow the panel', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', WRINKLE_CARE_ON)
        assert.equal(props().dry_level, 'Very')
        assert.equal(props().energy_mode, 'Normal')
        assert.equal(props().wrinkle_care, 'ON')
    })

    test('a run is followed through drying, pause and power-off', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', DRYING)
        assert.equal(props().status, 'Drying')
        assert.equal(props().course, 'Dry Time')
        assert.equal(props().remaining_time, 35)
        assert.equal(props().initial_time, 35)
        assert.equal(props().remote_start, 'ON')

        thinq.emit('data', PAUSED)
        assert.equal(props().status, 'Paused')
        assert.equal(props().remaining_time, 32)
        assert.equal(props().door_lock, 'OFF', 'locked')

        thinq.emit('data', POWER_OFF)
        assert.equal(props().power, 'OFF')
        assert.equal(props().status, 'Off')
        assert.equal(props().remote_start, 'OFF')
    })

    test('a start from the app is seen as detecting the load', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', DETECTING)
        assert.equal(props().status, 'Detecting Load Level')
        assert.equal(props().door_lock, 'OFF', 'locked')
        assert.equal(props().initial_time, 100)
    })

    test('a downloaded program is named from byte 31', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', TOWELS_LOADED)
        assert.equal(props().course, 'Downloaded program')
        assert.equal(props().downloaded_program, 'Towels')
        assert.equal(props().set_course, 'Towels')

        thinq.emit('data', AIR_DRY_LOADED)
        assert.equal(props().downloaded_program, 'Air Dry')
        assert.equal(props().energy_mode, 'Not selected')
        assert.equal(props().remaining_time, 60)

        thinq.emit('data', NORMAL_SELECTED)
        assert.equal(props().downloaded_program, 'None')
    })

    test("a cycle's energy is reported in Wh, as the LG app shows it", () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', DRY_TIME_END)
        assert.equal(props().status, 'End')
        assert.equal(props().energy, 245)
        thinq.emit('data', DRY_TIME_AUTO_OFF)
        assert.equal(props().status, 'Off')
        assert.equal(props().energy, 245, 'kept after the dryer powers off')
    })

    test('the error byte is decoded', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', ERROR_F1_PROBE)
        assert.equal(props().error, 'ON')
        assert.equal(props().error_message, 'Unknown error (F1)')
        thinq.emit('data', POWER_ON)
        assert.equal(props().error, 'OFF')
    })

    describe('status request on start', () => {
        const REQUEST = AABBDevice.frame(buf('F0ED1121010000001800'))
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

        test('asks for status after a delay when the dryer has not reported', async () => {
            const { thinq, dev } = makeDevice()
            thinq.resetRecorder()
            dev.statusRequestDelayMs = 30
            dev.start()
            assert.deepEqual(thinq.outbox, [])
            await sleep(60)
            assert.deepEqual(thinq.outbox.map(hex), [hex(REQUEST)])
        })

        test('stays quiet if the dryer reported first', async () => {
            const { thinq, dev } = makeDevice()
            dev.statusRequestDelayMs = 10
            dev.start()
            thinq.emit('data', POWER_ON)
            thinq.resetRecorder()
            await sleep(30)
            assert.deepEqual(thinq.outbox, [])
        })

        test('is cancelled when the device is dropped', async () => {
            const { thinq, dev } = makeDevice()
            thinq.resetRecorder()
            dev.statusRequestDelayMs = 10
            dev.start()
            dev.drop()
            await sleep(30)
            assert.deepEqual(thinq.outbox, [])
        })

        test("the dryer's answer is read as a status record", () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', STATUS_REPLY)
            assert.equal(props().status, 'Standby')
            assert.equal(props().downloaded_program, 'Economic Dry')
            assert.deepEqual([props().dry_level, props().energy_mode], ['Normal', 'Energy Saver'])
        })
    })

    describe('commands', () => {
        test('power and pause match what the LG app sends', () => {
            const { thinq, dev } = makeDevice()
            thinq.resetRecorder()
            dev.setProperty('power', 'ON')
            dev.setProperty('power', 'OFF')
            dev.setProperty('pause', '')
            assert.deepEqual(thinq.outbox.map(hex), [APP_POWER_ON, APP_POWER_OFF, APP_PAUSE])
        })

        test('running a programme reproduces the app starting Normal at Very, Dry Mode Normal', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', NORMAL_SELECTED)
            thinq.resetRecorder()
            dev.setProperty('set_dry_level', 'Very')
            dev.setProperty('set_energy_mode', 'Normal')
            dev.setProperty('run_programme', '')
            assert.deepEqual(thinq.outbox.map(hex), [APP_START_NORMAL_VERY])
        })

        test('a delay start reproduces the app starting Normal 3 hours later', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', POWER_ON)
            thinq.resetRecorder()
            dev.setProperty('set_course', 'Normal')
            dev.setProperty('set_delay', '3')
            assert.equal(props().set_delay, 3)
            dev.setProperty('run_programme', '')
            assert.deepEqual(thinq.outbox.map(hex), [APP_START_NORMAL_DELAYED])
            assert.equal(props().set_delay, 0, 'the delay is for that start only')
        })

        test('a delay outside 0 to 19 hours is ignored', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', NORMAL_SELECTED)
            dev.setProperty('set_delay', '4')
            dev.setProperty('set_delay', '20')
            dev.setProperty('set_delay', 'x')
            assert.equal(props().set_delay, 4)
        })

        test('the delay set is reported, counting down', () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', NORMAL_DELAY_SET)
            assert.equal(props().status, 'Delay Set')
            assert.equal(props().reserve_time, 180)
            assert.equal(props().remaining_time, 100)
            assert.equal(props().course, 'Normal')
        })

        test('Dry Time with a set time reproduces the app starting it at 50 minutes', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', POWER_ON)
            thinq.resetRecorder()
            dev.setProperty('set_course', 'Dry Time')
            dev.setProperty('set_dry_time', '50')
            assert.equal(props().set_dry_time, 50)
            dev.setProperty('run_programme', '')
            assert.deepEqual(thinq.outbox.map(hex), [APP_START_DRY_TIME_50])
        })

        test('choosing a dial course stages its own defaults, so it never starts without heat', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', POWER_ON) // nothing selected: energy mode and dry level read 0
            dev.setProperty('set_course', 'Dry Time')
            assert.deepEqual(
                [props().set_energy_mode, props().set_dry_level, props().set_dry_time],
                ['Energy Saver', 'Not selected', 30],
            )
            dev.setProperty('set_course', 'Normal')
            assert.deepEqual([props().set_energy_mode, props().set_dry_level], ['Energy Saver', 'Normal'])
            dev.setProperty('set_course', 'Bedding')
            assert.deepEqual([props().set_energy_mode, props().set_dry_level], ['Normal', 'Not selected'])
        })

        test('the set dry time follows the dryer while Dry Time is selected', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', DRYING) // Dry Time at 35 minutes
            assert.equal(props().set_dry_time, 35)
            dev.setProperty('set_dry_time', '62') // rounded to the 5-minute steps
            assert.equal(props().set_dry_time, 60)
            dev.setProperty('set_dry_time', '500') // out of range, ignored
            assert.equal(props().set_dry_time, 60)
        })

        test('Dry Time minutes are only sent for Dry Time', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', NORMAL_SELECTED)
            thinq.resetRecorder()
            dev.setProperty('set_dry_time', '90')
            dev.setProperty('run_programme', '')
            assert.equal(commandFields(hex(thinq.outbox[0])).get(0x70), '0000')
        })

        test('Wrinkle Care is sent in field 0f', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', NORMAL_SELECTED)
            thinq.resetRecorder()
            dev.setProperty('set_wrinkle_care', 'ON')
            dev.setProperty('run_programme', '')
            assert.equal(commandFields(hex(thinq.outbox[0])).get(0x0f), '01')
        })

        for (const [program, send] of Object.entries(APP_SEND)) {
            test(`choosing ${program} in HA sends the app's defaults for it`, () => {
                const { thinq, dev } = makeDevice()
                thinq.emit('data', POWER_ON)
                thinq.resetRecorder()
                dev.setProperty('set_course', program)
                dev.setProperty('run_programme', '')
                const expected = commandFields(send)
                expected.set(0x03, '01') // Start, which the send leaves out
                assert.deepEqual(commandFields(hex(thinq.outbox[0])), expected)
            })
        }

        test('a loaded downloaded program runs with what the dryer reports', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', TOWELS_LOADED)
            thinq.resetRecorder()
            dev.setProperty('run_programme', '')
            const sent = commandFields(hex(thinq.outbox[0]))
            assert.deepEqual([sent.get(0x16), sent.get(0x0c), sent.get(0x1f)], ['87', '02', '02'])
        })

        test('nothing is started with no course selected', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', POWER_ON)
            thinq.resetRecorder()
            dev.setProperty('run_programme', '')
            assert.deepEqual(thinq.outbox, [])
        })

        test('an idle dryer leaves every select in a state HA will accept', () => {
            const { ha, thinq, props } = makeDevice()
            thinq.emit('data', POWER_OFF)
            const cfg = ha.devices[DEVICE_ID].config!.components as Record<string, Record<string, unknown>>
            for (const name of ['set_course', 'set_dry_level', 'set_energy_mode']) {
                assert.ok((cfg[name].options as string[]).includes(props()[name] as string), name)
            }
        })
    })
})
