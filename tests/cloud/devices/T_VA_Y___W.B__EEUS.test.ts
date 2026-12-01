import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import DUT from '@/cloud/devices/T_VA_Y___W.B__EEUS'
import AABBDevice from '@/cloud/devices/aabb_device'
import type { Metadata } from '@/cloud/thinq'
import { MockHAConnection, MockThinq2Device, buf, hex } from '@/tests/helpers/mocks'

const DEVICE_ID = 'test-id'
const MODEL_ID = 'T_VA_Y___W.B__EEUS'
const META: Metadata = { modelId: MODEL_ID, modelName: MODEL_ID, swVersion: '1.0.0' }

// All captured from a real T_VA_Y___W.B__EEUS while bridged to the LG cloud on 2026-11-29. Each is a
// long-framed 0xEC envelope: the record being replaced, then the record replacing it. The comments
// give what the cloud reported for the same moment.

// Power-on: INITIAL, no course, drum light on, 21 cycles since Tub Clean
const POWER_ON = buf(
    'AAFF330A0076008CEC000100EC00640000000000000000000000000000000000000000000001810000000015040000000000000001002830000000000500040000000000000000000000000000000000000000000000010081000000001504000000000000004100283000000000050004000078ECBB',
)
// Dial to Normal: TEMP_30, SPIN_1000, SOILWASH_NORMAL, 116 min
const NORMAL_SELECTED = buf(
    'AAFF330A0076008D03000100EC0064000000000000000000000000000000000000000000010081000000001504000000000000004100283000000000050004000000030201062E00000000000000007400740000002E01008100000402150400000000000000410008310000000005000400002A8ABB',
)
// Extra Rinse turned on, on top of SOILWASH_INTENSIVE, TEMP_60 and SPIN_MAX: 198 min
const EXTRA_RINSE_ON = buf(
    'AAFF330A0076008D46000100EC0064000A05010B2E0000000000000000B900B90000002E0100810000040215040000000008000001000831000000000500040000000A05020B2E0000000000000000C600C60000002E0100810000050215040000000008000001004831000000000500040000DA18BB',
)
// Started: DETECTING, remoteStart ON, addGarment ON, door not yet locked
const DETECTING = buf(
    'AAFF330A0076008D5B000100EC0064000A05020B2E0000000000000000C600C60000002E0100810000050215040000000008000001004831000000000500040000000A05020B2E0000000000000000C600C60000002E03018100000502150400000000080000910048310000000005000400001B8ABB',
)
// Four seconds later: doorLock ON
const DOOR_LOCKED = buf(
    'AAFF330A0076008D5E000100EC0064000A05020B2E0000000000000000C600C60000002E0301810000050215040000000008000091004831000000000500040000000A05020B2E0000000000000000C600C60000002E03018100000502150400000000080000910148310000000005000400006939BB',
)
// Load detected: RUNNING, 110 min
const RUNNING = buf(
    'AAFF330A0076008D67000100EC0064000A05020B2E0000000000000000C600C60000002E0301810000050215040000000008000091014831000000000500040000000A05020B2E00000000000000006E006E0000002E0B038101000502150400000000080000910148310000000005000400000C77BB',
)
// RINSING: the washer clears soil and temp (NO_SOILWASH, NO_TEMP), 54 min left
const RINSING = buf(
    'AAFF330A00760091E6000100EC0064000A05020B2E000000000000000037006E019B002E0B03810100050215040000000008000011014831000000000500040000000000020B2E000000000000000036006E019C002E0C0B81010005021504000000000000001101483100000000050004000073B8BB',
)
// Final spin
const SPINNING = buf(
    'AAFF330A0076009369000100EC0064000000020B2E000000000000000016006E01B0002E0C0B810100050015040000000000000011014831000000000500040000000000000B2E000000000000000015006E01B1002E0E0C8101000500150400000000000000110108310000000005000400000F7FBB',
)
// END: 0 min, Tub Clean counter 22, remote start cleared, door still locked
const END = buf(
    'AAFF330A00760094B6000100EC0064000000000B2E000000000000000001006E01F0002E0E0C81010005001504000000000000001101083100000000050004000000000000002E000000000000000000006E01F0002E100E810000050016040000000000000041010831000000000500040000CF06BB',
)
// Dial to Bedding (DUVET): TEMP_COLD, SPIN_1000, 102 min
const BEDDING = buf(
    'AAFF330A00760096A4000100EC0064000000000000000000000000000000000001F00000010081000000001604000000000000004100283000000000050004000000030801061B00000000000000006600660000001B0100810900030316040000000000000041000830000000000500040000721FBB',
)
// Dial to Quick Wash (SPEED14): TEMP_20, SPIN_400, TURBOWASH_ON, 14 min
const QUICK_WASH = buf(
    'AAFF330A00760096D1000100EC006400030201062300000000000000005B005B00000023010081090003021604000000000000004100083000000000050004000000030101014B00000000000000000E000E0000004B0100810000010116040000000020000041000830000000000500040000791EBB',
)
// Dial to Tub Clean: TEMP_60, SPIN_DRAIN_ONLY, TURBOWASH_OFF, 77 min
const TUB_CLEAN = buf(
    'AAFF330A00760096E0000100EC006400030101014B00000000000000000E000E0000004B0100810000010116040000000020000001000830000000000500040000000305010C5500000000000000004D004D000000550100810000020216040000000000000001000830000000000500040000D64ABB',
)
// Paused from the app: PAUSE, preState RUNNING, 55 min frozen
const PAUSED = buf(
    'AAFF330A0076009774000100EC006400030201012E00000000000000003700390000002E0B0381010004021604000000000000009101083100000000050004000000030201012E00000000000000003700390000002E020B8101000402160400000000000000510108310000000005000400008B00BB',
)
// Powered off from the app: POWEROFF, every setting NO_*, remoteStart OFF, door still locked
const POWER_OFF = buf(
    'AAFF330A0076009789000100EC006400030201012E00000000000000003700390000002E020B81010004021604000000000000005101083100000000050004000000000000002E00000000000000003700390000002E00028100000400160400000000000000410108310000000005000400007B52BB',
)
// Under a second later: doorLock OFF
const POWER_OFF_UNLOCKED = buf(
    'AAFF330A007600978B000100EC006400000000002E00000000000000003700390000002E000281000004001604000000000000004101083100000000050004000000000000002E00000000000000003700390000002E00028100000400160400000000000000410008310000000005000400002117BB',
)
// "Send to Washer" from the app with Spin Only: course DOWNLOAD (0xff), cloudCourse SPIN_ONLY, SPIN_MAX
const SPIN_ONLY_LOADED = buf(
    'AAFF330A00760097C3000100EC00640000000000000000000000000000370039000000000100810000000016040000000000000041002831000000000500040000000000000BFF00000000000000001500150000004E010081090000001604000000000000000100083000810000050004000049BCBB',
)
// "Send to Washer" from the app with Sweat Stain (2026-11-30): course 0xff, programme 0xca at byte 42,
// base course NORMAL at byte 20, with Normal's defaults
const SWEAT_STAIN_LOADED = buf(
    'AAFF330A007600BE16000100EC006400000000000000000000000000000000000000000001008100000000160400000000000000410028300000000005000400000003020106FF00000000000000007400740000002E010081000004021604000000000000000100083100CA000005000400000E37BB',
)
// Sweat Stain after the app started it: Detecting -> Running, load level 9; the cloud reported
// cloudCourse SWEAT_STAINS
const SWEAT_STAIN_RUNNING = buf(
    'AAFF330A007600BEAB000100EC00640003020106FF00000000000000007400740000002E030181000004021604000000000000001101083100CA000005000400000003020106FF00000000000000007200740000002E0B0381090004021604000000000000001101083100CA00000500040000EB3EBB',
)
// Allergy Care running after the app started it: Hot, High spin, Steam on (byte 35 = 0x10); the cloud
// reported cloudCourse ALLERGIENE and STEAM_ON
const ALLERGY_CARE_RUNNING = buf(
    'AAFF330A007600BFDE000100EC00640000000000000000000000000000600074000F00000100810000000016040000000000000051012831000000000500040000000305010BFF0000000000000000A700A8000F00040B0381090005041604000000000010001101083000DE00000500040000CF9DBB',
)
// Not from the washer: its own powered-off record with only byte 19 changed to 0x03, sent to the
// LG cloud while bridged, which decoded it as error ERROR_OE. No real fault has been captured.
const ERROR_OE_PROBE = buf(
    'AAFF330A0076009562000100EC006400000000002E000000000000000000006E01F0002E001081000005001604000000000000000100083100000000050004000000000000002E000000000000000000006E01F0032E00108100000500160400000000000000010008310000000005000400007F39BB',
)

// The washer's answer to the status request F0ED1121010000001800 (2026-11-30): a single-record eb
// envelope. The cloud decoded it as INITIAL, course NOT_SELECTED, TCLCount 22.
const STATUS_REPLY = buf(
    'AAFF330A004400BD5F000100EB003200000000000000000000000000000000000000000001008100000000160400000000000000410028300000000005000400006B97BB',
)

// The end of a Quick Wash (2026-11-30): END, energy 0x0016, which the LG app reported as 22 Wh
const QUICK_WASH_END = buf(
    'AAFF330A007600CBEC000100EC006400000000004B000000000000000000000E0016004B100E81000001001704000000000000004101083000000000050004000000000000004B000000000000000000000E0016004B100E8100000100170400000000000000410008300000000005000400002BD0BB',
)

// Commands the LG app sent through the bridge.
const APP_POWER_ON = 'AA0DF0E5000201FF010201C7BB'
const APP_POWER_OFF = 'AA0DF0E5000201FF010200C4BB'
const APP_PAUSE = 'AA0DF0E5000201FF010302C1BB'
// Start of Normal with Extra Rinse, from a washer that had no course selected
const APP_START_NORMAL_EXTRA_RINSE =
    'AA30F0E5000201FF120A2E1E031F022106220017013400420035003E003B003D00430026000F0052007F0000030119BB'
// Start of Quick Wash from the app with a 2-hour Delay Start and TurboWash (field 35) on (2026-11-30):
// field 7f carries the delay as 00 78, 120 minutes
const APP_START_QUICK_WASH_DELAYED =
    'AA30F0E5000201FF120A4B1E031F012101220017003400420035013E003B003D00430026000F0052007F007803018EBB'
// The washer's answer to it: state Delay Set, with the 120 minutes at bytes 11..12 and Quick Wash's 14
const QUICK_WASH_DELAY_SET = buf(
    'AAFF330A007600D5A5000100EC006400030101014B00000000000078000E000E0000004B030181000001011704000000002000009101883000000000050004000000030101014B00000000000078000E000E0000004B0703810100010117040000000020000091018830000000000500040000FA28BB',
)
// Start of Allergy Care chosen in the app (2026-11-30): its defaults include Steam (field 3e = 1)
const APP_START_ALLERGY_CARE =
    'AA36F0E5000201FF1516DE0AFF0B810C041E031F05210B220017003400420035003E013B003D00430026000F0052007F00000301EBBB'
// "Send to Washer" for each other downloadable programme with its defaults (2026-11-29/30). These load
// the programme without starting it, and put 0b before 0a.
const APP_SEND: Record<string, string> = {
    'Baby Wear':
        'AA34F0E5000201FF1416680B810AFF0C071E031F052106220017003400420035003E013B003D00430026000F0052007F00006ABB',
    Sportswear:
        'AA34F0E5000201FF1416750B810AFF0C4F1E031F032104220017003400420035003E003B003D00430026000F0052007F0000DABB',
    Sanitary:
        'AA34F0E5000201FF1416600B810AFF0C3C1E031F052106220017003400420035003E003B003D00430026000F0052007F00003EBB',
    Wool: 'AA34F0E5000201FF1416DD0B810AFF0C1F1E031F012101220017003400420035003E003B003D00430026000F0052007F000097BB',
    'Small Load':
        'AA34F0E5000201FF1416980B810AFF0C341E031F012104220017003400420035003E003B003D00430026000F0052007F0000C0BB',
    'Single Garment':
        'AA34F0E5000201FF14168D0B810AFF0C341E031F012104220017003400420035003E003B003D00430026000F0052007F0000DFBB',
    'Cold Wash':
        'AA34F0E5000201FF14169D0B810AFF0C2E1E031F082106220017003400420035003E003B003D00430026000F0052007F0000C8BB',
    'Minimize Detergent Residue':
        'AA34F0E5000201FF14169F0B810AFF0C2E1E031F022106220017013400420035003E003B003D00430026000F0052007F0000CFBB',
    'Rinse + Spin':
        'AA34F0E5000201FF1416900B810AFF0C371E031F00210B220017003400420035003E003B003D00430026000F0052007F0000C3BB',
    'Perm. Press':
        'AA34F0E5000201FF1416DF0B810AFF0C2B1E031F032106220017003400420035003E003B003D00430026000F0052007F000082BB',
    'Spin Only':
        'AA34F0E5000201FF1416810B810AFF0C4E1E001F00210B220017003400420035003E003B003D00430026000F0052007F0000CEBB',
    'Sweat Stain':
        'AA34F0E5000201FF1416CA0B810AFF0C2E1E031F022106220017003400420035003E003B003D00430026000F0052007F000091BB',
}

// A command's (field, value) pairs, keyed by field, so commands that order fields differently compare
function commandFields(frame: string) {
    const body = buf(frame).subarray(2, -2) // strip AA <len> ... <crc> BB
    const fields = new Map<number, string>()
    for (let i = 7; i < body.length; ) {
        const width = body[i] === 0x7f ? 2 : 1
        fields.set(body[i], hex(body.subarray(i + 1, i + 1 + width)))
        i += 1 + width
    }
    return fields
}

// Start of the downloaded Sweat Stain, with its defaults
const APP_START_SWEAT_STAIN =
    'AA36F0E5000201FF1516CA0AFF0B810C2E1E031F022106220017003400420035003E003B003D00430026000F0052007F000003019EBB'

function makeDevice() {
    const ha = new MockHAConnection()
    const thinq = new MockThinq2Device(DEVICE_ID, META)
    const dev = new DUT(ha.asConnection(), thinq, META)
    return { ha, thinq, dev, props: () => ha.devices[DEVICE_ID].properties }
}

describe(MODEL_ID, () => {
    test('power-on is reported as Standby with no course', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', POWER_ON)
        assert.equal(props().power, 'ON')
        assert.equal(props().status, 'Standby')
        assert.equal(props().course, 'Not selected')
        assert.equal(props().cycles, 21)
        assert.equal(props().error, 'OFF')
    })

    test('a status envelope is acked by its sequence number', () => {
        const { thinq } = makeDevice()
        thinq.resetRecorder()
        thinq.emit('data', POWER_ON) // sequence 0x8cec
        const acks = thinq.sent.filter((m) => m.cmd === 'ack').map((m) => m.data)
        assert.deepEqual(acks, [hex(AABBDevice.frame(buf('f0000a048cec')))])
    })

    test('a course chosen on the dial reports its defaults', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', NORMAL_SELECTED)
        assert.equal(props().course, 'Normal')
        assert.equal(props().temp, 'Warm')
        assert.equal(props().spin, 'Medium High')
        assert.equal(props().soil, 'Normal')
        assert.equal(props().extra_rinse, 'OFF')
        assert.equal(props().remaining_time, 116)
        assert.equal(props().initial_time, 116)
    })

    test('every dial course decodes with its own settings', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', BEDDING)
        assert.deepEqual([props().course, props().temp, props().spin], ['Bedding', 'Cold', 'Medium High'])
        thinq.emit('data', QUICK_WASH)
        assert.deepEqual([props().course, props().temp, props().spin], ['Quick Wash', 'Cool', 'Low'])
        assert.equal(props().turbowash, 'ON', 'Quick Wash forces TurboWash')
        thinq.emit('data', TUB_CLEAN)
        assert.deepEqual([props().course, props().temp, props().spin], ['Tub Clean', 'Hot', 'No Spin'])
        assert.equal(props().turbowash, 'OFF')
    })

    test('extra rinse and the heavier settings are decoded', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', EXTRA_RINSE_ON)
        assert.equal(props().extra_rinse, 'ON')
        assert.equal(props().soil, 'Heavy')
        assert.equal(props().temp, 'Hot')
        assert.equal(props().spin, 'High')
        assert.equal(props().remaining_time, 198)
    })

    test('a cycle runs through detection, washing, rinsing and spinning to the end', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', DETECTING)
        assert.equal(props().status, 'Detecting Load Level')
        assert.equal(props().remote_start, 'ON')
        assert.equal(props().door_lock, 'ON', "unlocked: HA's lock class reads ON as unlocked")

        thinq.emit('data', DOOR_LOCKED)
        assert.equal(props().door_lock, 'OFF', 'locked')

        thinq.emit('data', RUNNING)
        assert.equal(props().status, 'Washing')
        assert.equal(props().remaining_time, 110)
        assert.equal(props().initial_time, 110)

        thinq.emit('data', RINSING)
        assert.equal(props().status, 'Rinsing')
        assert.equal(props().temp, 'Not selected', 'the washer clears temperature once washing is over')
        assert.equal(props().soil, 'Not selected')
        assert.equal(props().remaining_time, 54)

        thinq.emit('data', SPINNING)
        assert.equal(props().status, 'Spinning')

        thinq.emit('data', END)
        assert.equal(props().status, 'End')
        assert.equal(props().remaining_time, 0)
        assert.equal(props().cycles, 22)
        assert.equal(props().remote_start, 'OFF')
    })

    test('pause and power-off are reported', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', PAUSED)
        assert.equal(props().status, 'Paused')
        assert.equal(props().remaining_time, 55)

        thinq.emit('data', POWER_OFF)
        assert.equal(props().power, 'OFF')
        assert.equal(props().status, 'Off')
        assert.equal(props().spin, 'Not selected')
        assert.equal(props().remote_start, 'OFF')
        assert.equal(props().door_lock, 'OFF', 'still locked: the door unlocks in the next record, not this one')

        thinq.emit('data', POWER_OFF_UNLOCKED)
        assert.equal(props().door_lock, 'ON', 'unlocked')
    })

    test('a downloaded program is reported by name, not as an unknown course', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', SPIN_ONLY_LOADED)
        assert.equal(props().course, 'Downloaded program')
        assert.equal(props().downloaded_program, 'Spin Only')
        assert.equal(props().spin, 'High')

        thinq.emit('data', NORMAL_SELECTED)
        assert.equal(props().downloaded_program, 'None')
    })

    test('a downloaded program is named from byte 42, not its base course', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', SWEAT_STAIN_LOADED)
        assert.equal(props().course, 'Downloaded program')
        assert.equal(props().downloaded_program, 'Sweat Stain')
        assert.deepEqual([props().soil, props().temp, props().spin], ['Normal', 'Warm', 'Medium High'])

        thinq.emit('data', SWEAT_STAIN_RUNNING)
        assert.equal(props().status, 'Washing')
        assert.equal(props().downloaded_program, 'Sweat Stain')
        assert.equal(props().remaining_time, 114)
        assert.equal(props().steam, 'OFF')
    })

    test('a program with Steam reports it', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', ALLERGY_CARE_RUNNING)
        assert.equal(props().downloaded_program, 'Allergy Care')
        assert.equal(props().set_course, 'Allergy Care')
        assert.equal(props().steam, 'ON')
        assert.deepEqual([props().temp, props().spin, props().status], ['Hot', 'High', 'Washing'])
    })

    test("a cycle's energy is reported in Wh, as the LG app shows it", () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', QUICK_WASH_END)
        assert.equal(props().status, 'End')
        assert.equal(props().energy, 22)
    })

    describe('notifications', () => {
        // Captured 2026-11-30: as a Quick Wash ended, and 19 min 58 s later, with the door still shut,
        // when the LG app alerted "laundry not removed"
        const CYCLE_COMPLETE = buf('AA0933720000000DBB')
        const LAUNDRY_NOT_REMOVED = buf('AA093372019000BCBB')
        // with Remote Start turned off
        const REMOTE_START_OFF = buf('AA09337200C80075BB')

        test('the end of a cycle is an event', () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', CYCLE_COMPLETE)
            assert.deepEqual(JSON.parse(props().notification as string), { event_type: 'cycle_complete' })
        })

        test('laundry left in the washer is an event', () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', LAUNDRY_NOT_REMOVED)
            assert.deepEqual(JSON.parse(props().notification as string), { event_type: 'laundry_not_removed' })
        })

        test('opening and closing the door is reported, with the washer off', () => {
            // Captured 2026-11-30, 25 minutes after a cycle ended: log records 10 0b 01 02 10 <00 | 01>
            const DOOR_OPENED = buf('AAFF330A001800D7FB000101030006100B010210000DB9BB')
            const DOOR_CLOSED = buf('AAFF330A001800D80A000101030006100B01021001173ABB')
            const { thinq, props } = makeDevice()
            thinq.emit('data', DOOR_OPENED)
            assert.equal(props().door, 'ON')
            thinq.emit('data', DOOR_CLOSED)
            assert.equal(props().door, 'OFF')
        })

        test('Remote Start changes are not events', () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', REMOTE_START_OFF)
            assert.equal(props().notification, undefined)
        })
    })

    test('the error byte is decoded', () => {
        const { thinq, props } = makeDevice()
        thinq.emit('data', ERROR_OE_PROBE)
        assert.equal(props().error, 'ON')
        assert.equal(props().error_message, 'Water drain error (OE)')
    })

    describe('status request on start', () => {
        const REQUEST = AABBDevice.frame(buf('F0ED1121010000001800'))
        const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

        test('asks for status after a delay when the washer has not reported', async () => {
            const { thinq, dev } = makeDevice()
            thinq.resetRecorder()
            dev.statusRequestDelayMs = 30
            dev.start()
            assert.deepEqual(thinq.outbox, [])
            await sleep(60)
            assert.deepEqual(thinq.outbox.map(hex), [hex(REQUEST)])
        })

        test("the washer's answer is read as a status record", () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', STATUS_REPLY)
            assert.equal(props().power, 'ON')
            assert.equal(props().status, 'Standby')
            assert.equal(props().course, 'Not selected')
            assert.equal(props().cycles, 22)
            assert.equal(props().error, 'OFF')
        })

        test('stays quiet if the washer reported first', async () => {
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

        test('running a programme reproduces the app starting Normal with Extra Rinse', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', POWER_ON) // no course selected, as when the app sent it
            thinq.resetRecorder()

            dev.setProperty('set_course', 'Normal')
            dev.setProperty('set_soil', 'Normal')
            dev.setProperty('set_temp', 'Warm')
            dev.setProperty('set_spin', 'Medium High')
            dev.setProperty('set_extra_rinse', 'ON')
            dev.setProperty('run_programme', '')

            assert.deepEqual(thinq.outbox.map(hex), [APP_START_NORMAL_EXTRA_RINSE])
        })

        test('an untouched start runs what the dial already says', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', NORMAL_SELECTED)
            dev.setProperty('set_extra_rinse', 'ON')
            thinq.resetRecorder()
            dev.setProperty('run_programme', '')

            // Normal's reported defaults plus the one change, i.e. the same frame the app sent
            assert.deepEqual(thinq.outbox.map(hex), [APP_START_NORMAL_EXTRA_RINSE])
        })

        test('a chosen setting shows at once and is released once it has run', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', NORMAL_SELECTED)
            dev.setProperty('set_spin', 'Low')
            assert.equal(props().set_spin, 'Low')

            dev.setProperty('run_programme', '')
            thinq.emit('data', NORMAL_SELECTED)
            assert.equal(props().set_spin, 'Medium High', 'back to following the washer')
        })

        test('a delay start is sent in minutes, as the app sent a 2-hour delay', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', POWER_ON)
            thinq.resetRecorder()

            dev.setProperty('set_course', 'Quick Wash')
            dev.setProperty('set_delay', '2')
            assert.equal(props().set_delay, 2)
            dev.setProperty('run_programme', '')

            // Quick Wash's TurboWash comes with the course, as in the app
            assert.deepEqual(thinq.outbox.map(hex), [APP_START_QUICK_WASH_DELAYED])
            assert.equal(props().set_delay, 0, 'the delay is for that start only')
        })

        test('TurboWash comes on with Quick Wash, can be changed, and goes off with another course', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', POWER_ON)
            dev.setProperty('set_course', 'Quick Wash')
            assert.equal(props().set_turbowash, 'ON')
            dev.setProperty('set_course', 'Normal')
            assert.equal(props().set_turbowash, 'OFF')

            dev.setProperty('set_turbowash', 'ON')
            thinq.resetRecorder()
            dev.setProperty('run_programme', '')
            // the app's Normal start, with Extra Rinse (field 17) off and TurboWash (field 35) on
            const body = APP_START_NORMAL_EXTRA_RINSE.slice(4, -4)
                .replace('22001701', '22001700')
                .replace('35003E', '35013E')
            assert.deepEqual(thinq.outbox.map(hex), [hex(AABBDevice.frame(buf(body)))])
        })

        test('a delay outside 0 to 19 hours is ignored', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', NORMAL_SELECTED)
            dev.setProperty('set_delay', '3')
            dev.setProperty('set_delay', '20')
            dev.setProperty('set_delay', 'x')
            assert.equal(props().set_delay, 3)
        })

        test('the delay set is reported, counting down', () => {
            const { thinq, props } = makeDevice()
            thinq.emit('data', QUICK_WASH_DELAY_SET)
            assert.equal(props().status, 'Delay Set')
            assert.equal(props().reserve_time, 120)
            assert.equal(props().course, 'Quick Wash')
            assert.equal(props().turbowash, 'ON')
        })

        test('running a loaded downloaded program reproduces the app starting Sweat Stain', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', SWEAT_STAIN_LOADED)
            thinq.resetRecorder()
            dev.setProperty('run_programme', '')
            assert.deepEqual(thinq.outbox.map(hex), [APP_START_SWEAT_STAIN])
        })

        test('choosing Allergy Care in HA reproduces the app starting it, Steam included', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', POWER_ON)
            thinq.resetRecorder()
            dev.setProperty('set_course', 'Allergy Care')
            assert.equal(props().set_course, 'Allergy Care')
            assert.deepEqual([props().set_temp, props().set_spin], ['Hot', 'High'])
            dev.setProperty('run_programme', '')
            assert.deepEqual(thinq.outbox.map(hex), [APP_START_ALLERGY_CARE])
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

        test('settings changed after choosing a downloaded program are kept', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', POWER_ON)
            thinq.resetRecorder()
            dev.setProperty('set_course', 'Wool')
            dev.setProperty('set_temp', 'Cold')
            dev.setProperty('run_programme', '')
            assert.equal(commandFields(hex(thinq.outbox[0])).get(0x1f), '08')
        })

        test('choosing a dial course stages its own defaults, so an idle washer is not sent zeros', () => {
            const { thinq, dev, props } = makeDevice()
            thinq.emit('data', POWER_ON) // nothing selected: soil, temperature and spin read 0
            dev.setProperty('set_course', 'Bedding')
            assert.deepEqual([props().set_soil, props().set_temp, props().set_spin], ['Normal', 'Cold', 'Medium High'])
            dev.setProperty('set_course', 'Tub Clean')
            assert.deepEqual([props().set_temp, props().set_spin], ['Hot', 'No Spin'])
        })

        test('choosing a dial course in HA overrides a loaded downloaded program', () => {
            const { thinq, dev } = makeDevice()
            thinq.emit('data', SWEAT_STAIN_LOADED)
            thinq.resetRecorder()
            dev.setProperty('set_course', 'Normal')
            dev.setProperty('run_programme', '')
            const sent = hex(thinq.outbox[0])
            assert.ok(sent.startsWith('AA30F0E5000201FF120A2E1E03'), sent)
        })

        test('an idle washer leaves every select in a state HA will accept', () => {
            const { ha, thinq, props } = makeDevice()
            thinq.emit('data', POWER_OFF)
            const cfg = ha.devices[DEVICE_ID].config!.components as Record<string, Record<string, unknown>>
            for (const name of ['set_course', 'set_temp', 'set_spin', 'set_soil']) {
                assert.ok((cfg[name].options as string[]).includes(props()[name] as string), name)
            }
        })
    })
})
