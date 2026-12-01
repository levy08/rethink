import HADevice from './base'
import { Device as Thinq2Device } from '../thinq2/device'
import { type Connection } from '../homeassistant'
import { type Metadata } from '../thinq'
import { allowExtendedType } from '@/util/casting'
import AABBDevice from './aabb_device'
import { Enum } from '@/util/enum'

// LG WashTower washer, thinq2 deviceType 221 (modelJson: "US WT24 Washer").
//
// The status record is TLVE5BB's 50-byte layout - soil, temp, rinses, spin, the two times, state and
// the tub clean counter all sit at the same offsets - but under class byte 0x33 rather than 0x20, and
// with different enum codes, so it is not an alias. Every offset and code below was confirmed against
// the LG cloud's own decoding while bridged, either from the washer's real traffic or, where noted,
// by sending modified records to the cloud and reading back what it made of them.

const CLASS_BYTE = 0x33
const RECORD_LEN = 50

// The washer itself raises the LG app's push notifications, as 33 72 <code16> 00 frames, which the
// cloud only relays. Seen 2026-11-29 and 2026-11-30: 0000 as a cycle ended, then 0190 20 minutes later
// with the door still shut, when the app sent its "laundry not removed" alert (the reminder came even
// though the washer had powered itself off after the cycle). 00c9 and 00c8 come with Remote Start
// being turned on and off, which the status record already reports, so they aren't events here.
const FRAME_TYPE_EVENT = 0x72
const NOTIFICATIONS = Enum.of({
    cycle_complete: 0x0000,
    laundry_not_removed: 0x0190,
})
const EVENT_REMOTE_START_OFF = 0x00c8

// Besides status records (inner type 00 EC/EB), the washer's envelopes carry log records under inner
// type 01 03. The 6-byte one with id 0x10, 10 0b 01 02 10 <v>, comes whenever the door is opened
// (v = 0) or closed (v = 1), powered on or off: seen 2026-11-29 as the washer was loaded, and
// 2026-11-30 opening and closing the door 25 minutes after a cycle had ended and the washer had
// switched itself off. Nothing reports the door's position until it next moves.
const LOG_RECORD_TYPE = 0x0103
const LOG_DOOR = Buffer.from('100b010210', 'hex')
const DOOR_OPEN = 0
const EVENT_REMOTE_START_ON = 0x00c9

// modelJson's state indices, labelled as the LG app shows them (this model's en-US language pack).
// The pack's sentences for END ("The cycle has been finished."), ERROR ("Product requires attention")
// and POWEROFF ("Power Off") are shortened to End, Error and Off. 20 (WASH_REFRESHING in modelJson) is
// left out: the cloud decodes that code as STEAM_SOFTENER, so the two sources disagree and the washer
// has not been seen using it.
const STATUS = Enum.of({
    Off: 0,
    Standby: 1,
    Paused: [2, 35], // 35: AUTO_DT_OPEN_PAUSE
    'Detecting Load Level': 3,
    'Delay Set': 7,
    Washing: 11,
    Rinsing: 12,
    'Rinse Hold': 13,
    Spinning: 14,
    Drying: 15,
    End: [16, 42], // 42: END_REMOTE_MAINTAIN_ON
    'Cool Down': 17,
    Refreshing: 21,
    Error: 22,
    Configuring: 36, // CONFIRM_START_FOR_CONTROL
    Steam: 43,
    KeepFresh: 47, // LAUNDRYCARE, "KeepFresh is on"
    Cleaning: 48, // EZDISPENSE_CLEANING
    'Waiting to be completed': 49,
})

// modelJson's error indices for this model. They differ from washer_common's ERRORS, which numbers
// the same faults differently. Byte 19 was located by sending records to the cloud: 0x09 came back
// as ERROR_LE and 0x03 as ERROR_OE.
const ERRORS = Enum.of({
    OK: 0,
    'Water supply error (IE)': 2,
    'Water drain error (OE)': 3,
    'Out of balance error (UE)': 4,
    'Overfill error (FE)': 5,
    'Water level sensor error (PE)': 7,
    'Temperature sensor error (tE)': 8,
    'Locked motor error (LE)': 9,
    'Unknown error (CE)': 10,
    'Unknown error (dHE)': 11,
    'Unknown error (FF)': 13,
    'Unknown error (dCE)': 14,
    'EEPROM error (EE)': 15,
    'Unknown error (PS)': 19,
    'Door open error (dE1)': 20,
    'Door lock error (dE2)': 21,
    'Door sensor error (dE4)': 22,
    'Vibration sensor error (vS)': 23,
    'Power fail error (PF)': 35,
})

// The six dial positions, each confirmed by turning the dial to it and reading the code the washer
// reported; names as printed on the panel. modelJson calls them NORMAL, HEAVYDUTY, DUVET, DELICATES,
// SPEED14 and TUB_CLEAN. washer_common's COURSES does not apply: it has Duvet at 0x05.
const COURSES = Enum.of({
    'Not selected': 0,
    Normal: 0x2e,
    'Heavy Duty': 0x23,
    Bedding: 0x1b,
    Delicates: 0x16,
    'Quick Wash': 0x4b,
    'Tub Clean': 0x55,
})

// Byte 5 reads 0xff while a downloaded programme is selected. Byte 42 then holds the programme and
// byte 20 the course it is built on (Sweat Stain: 42 = 0xca, 20 = 0x2e NORMAL). For the dial courses
// byte 20 simply repeats byte 5 and byte 42 is 0.
const COURSE_DOWNLOADED = 0xff
const DOWNLOADED_PROGRAM_OFFSET = 42

// Byte 42's codes for this model's downloadable programmes (modelJson's SmartCourse table), named as in
// the language pack. Spin Only and Sweat Stain were seen from the real washer after "Send to Washer";
// the rest come from probing the cloud's decoding of byte 42 (cloudCourse) over 0x01-0xfe on
// 2026-11-30, which gave a distinct name for every code.
const DOWNLOADED_PROGRAMS = Enum.of({
    Sanitary: 0x60,
    'Baby Wear': 0x68,
    Sportswear: 0x75,
    'Spin Only': 0x81,
    'Single Garment': 0x8d,
    'Rinse + Spin': 0x90,
    'Small Load': 0x98,
    'Cold Wash': 0x9d,
    'Minimize Detergent Residue': 0x9f,
    'Sweat Stain': 0xca,
    Wool: 0xdd,
    'Allergy Care': 0xde,
    'Perm. Press': 0xdf,
})

// What the LG app sends for each downloadable programme ("Send to Washer" and Start, captured
// 2026-11-29/30 for all 13): its base course (byte 20, field 0c) and its default soil, temperature,
// spin, Extra Rinse and Steam. Choosing a programme in HA stages these, as the app does.
type ProgramDefaults = { base: number; soil: number; temp: number; spin: number; extra_rinse: number; steam: number }
const PROGRAM_DEFAULTS: Record<number, ProgramDefaults> = {
    0x60: { base: 0x3c, soil: 3, temp: 5, spin: 6, extra_rinse: 0, steam: 0 }, // Sanitary: SANITARY
    0x68: { base: 0x07, soil: 3, temp: 5, spin: 6, extra_rinse: 0, steam: 1 }, // Baby Wear: BABY_STEAMCARE
    0x75: { base: 0x4f, soil: 3, temp: 3, spin: 4, extra_rinse: 0, steam: 0 }, // Sportswear: SPORTS_WEARS
    0x81: { base: 0x4e, soil: 0, temp: 0, spin: 11, extra_rinse: 0, steam: 0 }, // Spin Only: SPIN_ONLY
    0x8d: { base: 0x34, soil: 3, temp: 1, spin: 4, extra_rinse: 0, steam: 0 }, // Single Garment: QUICK30
    0x90: { base: 0x37, soil: 3, temp: 0, spin: 11, extra_rinse: 0, steam: 0 }, // Rinse + Spin: RINSE_SPIN
    0x98: { base: 0x34, soil: 3, temp: 1, spin: 4, extra_rinse: 0, steam: 0 }, // Small Load: QUICK30
    0x9d: { base: 0x2e, soil: 3, temp: 8, spin: 6, extra_rinse: 0, steam: 0 }, // Cold Wash: NORMAL
    0x9f: { base: 0x2e, soil: 3, temp: 2, spin: 6, extra_rinse: 1, steam: 0 }, // Minimize Detergent Residue: NORMAL
    0xca: { base: 0x2e, soil: 3, temp: 2, spin: 6, extra_rinse: 0, steam: 0 }, // Sweat Stain: NORMAL
    0xdd: { base: 0x1f, soil: 3, temp: 1, spin: 1, extra_rinse: 0, steam: 0 }, // Wool: GENTLECARE
    0xde: { base: 0x04, soil: 3, temp: 5, spin: 11, extra_rinse: 0, steam: 1 }, // Allergy Care: ALLERGY_SPASTEAM
    0xdf: { base: 0x2b, soil: 3, temp: 3, spin: 6, extra_rinse: 0, steam: 0 }, // Perm. Press: MIX
}

// Each dial course's defaults, from modelJson's Course table (its function defaults), which match
// what the washer reported when the dial was turned to each. Choosing a course in HA stages these, as
// the panel and app do, so an idle washer (soil, temperature and spin reading 0) is not sent zeros.
// TurboWash is on by default only for Quick Wash, which the washer reported with it on as soon as the
// dial reached it (2026-11-29), and which the app started with it on (2026-11-30).
type CourseDefaults = { soil: number; temp: number; spin: number; turbowash: number }
const COURSE_DEFAULTS: Record<number, CourseDefaults> = {
    0x2e: { soil: 3, temp: 2, spin: 6, turbowash: 0 }, // Normal
    0x1b: { soil: 3, temp: 8, spin: 6, turbowash: 0 }, // Bedding (DUVET)
    0x23: { soil: 3, temp: 2, spin: 6, turbowash: 0 }, // Heavy Duty
    0x16: { soil: 3, temp: 1, spin: 4, turbowash: 0 }, // Delicates
    0x4b: { soil: 3, temp: 1, spin: 1, turbowash: 1 }, // Quick Wash (SPEED14)
    0x55: { soil: 3, temp: 5, spin: 12, turbowash: 0 }, // Tub Clean, Drain Only
}

// Set course offers the dial courses and the downloadable programmes in one list.
const COURSE_OPTIONS = [...COURSES.options, ...DOWNLOADED_PROGRAMS.options]

// Codes are modelJson's indices, cross-checked with the cloud. Labels are the language pack's, which
// names them by feel (Cool, Warm, Very Warm, ...) rather than by degrees.
const TEMPERATURES = Enum.of({
    'Not selected': 0,
    Cold: 8,
    Cool: 1,
    Warm: 2,
    'Very Warm': 3,
    Hot: 5,
})

// Labels from the language pack. SPIN_1400 (code 9) exists in modelJson but no course offers it, so
// it is not listed; the pack labels it High too, like Max (11). The pack calls Drain Only (12)
// "No Spin", as the app does.
const SPINS = Enum.of({
    'Not selected': 0,
    'No Spin': 0x0c,
    Low: 1,
    Medium: 4,
    'Medium High': 6,
    High: 0x0b,
})

// modelJson's TIMESAVE and INTENSIVE are labelled Light and Heavy in the language pack and on the panel.
const SOIL_LEVELS = Enum.of({
    'Not selected': 0,
    Light: 9,
    Normal: 3,
    Heavy: 10,
})

// Commands are F0 E5 00 02 01 FF <field count> followed by (field id, value) pairs, every value one
// byte except 0x7f's two. The washer acks with 33 00 E5 00 and then answers 33 E6 with a result byte
// per field and its new status record.
const COMMAND_HEADER = [0xf0, 0xe5, 0x00, 0x02, 0x01, 0xff]

const FIELD_POWER = 0x02
const FIELD_OPERATION = 0x03
const FIELD_COURSE = 0x0a
const FIELD_SOIL = 0x1e
const FIELD_TEMP = 0x1f
const FIELD_SPIN = 0x21
const FIELD_EXTRA_RINSE = 0x17
// Delay Start, two bytes big-endian, in minutes: the app sent 00 78 for a 2-hour delay (2026-11-30),
// after which the washer reported state Delay Set and 120 at bytes 11..12. The app offers whole hours,
// 1 to 19 (modelJson's reserveTimeHour range); 0 starts at once.
const FIELD_DELAY = 0x7f
const DELAY_MAX_HOURS = 19
// Only sent for a downloaded programme: 16 = the programme (byte 42's code), 0c = its base course
// (byte 20's), 0b = 0x81 (meaning unknown), with course 0a = 0xff.
const FIELD_DOWNLOADED_PROGRAM = 0x16
const FIELD_DOWNLOAD_FLAG = 0x0b
const FIELD_BASE_COURSE = 0x0c
const DOWNLOAD_FLAG = 0x81

const OPERATION_START = 0x01
const OPERATION_PAUSE = 0x02

// The option fields the LG app sends alongside the ones above, in the app's order. 3e is Steam: the
// app sends 1 for Allergy Care and Baby Wear, and the cloud reported STEAM_ON with them. The others
// have only ever been sent as 0, so they are sent as 0 here too.
const FIELD_STEAM = 0x3e
// 35 is TurboWash: the app sent 1 starting Quick Wash with it on (2026-11-30), and the washer then
// reported byte 34's 0x20 bit, as it does when the dial reaches Quick Wash
const FIELD_TURBOWASH = 0x35
const OPTION_FIELDS = [0x34, 0x42, FIELD_TURBOWASH, FIELD_STEAM, 0x3b, 0x3d, 0x43, 0x26, 0x0f, 0x52]

// See start(): sent once, a little after rethink starts, if the washer has not reported by then.
const STATUS_REQUEST = 'F0ED1121010000001800'
const STATUS_REQUEST_DELAY_MS = 10_000

function twoBytes(value: number) {
    return [value >> 8, value & 0xff]
}

export default class Device extends AABBDevice {
    // Starting a programme is one compound command, so the settings chosen in HA are held here until
    // Run programme is pressed, each defaulting to what the washer last reported. This in-memory
    // staging is the same approach as Y_V8_Y___W.B32QEUK's.
    private pending = new Map<string, number>()
    // program and base are the downloaded programme the washer holds (bytes 42 and 20), while course
    // reads 0xff
    private reported = {
        course: 0,
        program: 0,
        base: 0,
        soil: 0,
        temp: 0,
        spin: 0,
        extra_rinse: 0,
        steam: 0,
        turbowash: 0,
    }
    // Delay Start in hours, staged like the settings above but not reported back by the washer
    // (bytes 11..12 count the delay down instead), so it simply holds until Run programme sends it.
    private delayHours = 0
    private haveStatus = false
    statusRequestDelayMs = STATUS_REQUEST_DELAY_MS // overridable for tests
    private statusRequestTimer: ReturnType<typeof setTimeout> | undefined

    constructor(HA: Connection, thinq: Thinq2Device, meta: Metadata) {
        // The LG cloud acks every envelope this washer sends (f0 00 0a 04 <seq>), so rethink does too.
        super(HA, thinq, true)
        this.setConfig(
            allowExtendedType({
                ...HADevice.config(meta, { name: 'LG Washer' }),
                components: {
                    notification: {
                        platform: 'event',
                        unique_id: '$deviceid-notification',
                        state_topic: '$this/notification',
                        name: 'Notification',
                        icon: 'mdi:bell-ring-outline',
                        event_types: NOTIFICATIONS.options,
                    },
                    power: {
                        platform: 'switch',
                        unique_id: '$deviceid-power',
                        state_topic: '$this/power',
                        command_topic: '$this/power/set',
                        name: '',
                        icon: 'mdi:washing-machine',
                    },
                    pause: {
                        platform: 'button',
                        unique_id: '$deviceid-pause',
                        command_topic: '$this/pause/set',
                        payload_press: '',
                        name: 'Pause',
                        icon: 'mdi:pause-circle-outline',
                    },
                    run_programme: {
                        platform: 'button',
                        unique_id: '$deviceid-run_programme',
                        command_topic: '$this/run_programme/set',
                        payload_press: '',
                        name: 'Run programme',
                        icon: 'mdi:play-box-outline',
                    },
                    status: {
                        platform: 'sensor',
                        unique_id: '$deviceid-status',
                        state_topic: '$this/status',
                        name: 'Status',
                        icon: 'mdi:state-machine',
                        device_class: 'enum',
                        options: STATUS.options,
                    },
                    error: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-error',
                        state_topic: '$this/error',
                        name: 'Error',
                        icon: 'mdi:check-circle',
                        device_class: 'problem',
                        entity_category: 'diagnostic',
                    },
                    error_message: {
                        platform: 'sensor',
                        unique_id: '$deviceid-error-message',
                        state_topic: '$this/error_message',
                        name: 'Error message',
                        icon: 'mdi:alert-circle-outline',
                        device_class: 'enum',
                        entity_category: 'diagnostic',
                        options: ERRORS.options,
                    },
                    course: {
                        platform: 'sensor',
                        unique_id: '$deviceid-course',
                        state_topic: '$this/course',
                        name: 'Course',
                        icon: 'mdi:pin-outline',
                    },
                    downloaded_program: {
                        platform: 'sensor',
                        unique_id: '$deviceid-downloaded_program',
                        state_topic: '$this/downloaded_program',
                        name: 'Downloaded program',
                        icon: 'mdi:download',
                    },
                    temp: {
                        platform: 'sensor',
                        unique_id: '$deviceid-temp',
                        state_topic: '$this/temp',
                        name: 'Temperature',
                        device_class: 'enum',
                        options: TEMPERATURES.options,
                    },
                    spin: {
                        platform: 'sensor',
                        unique_id: '$deviceid-spin',
                        state_topic: '$this/spin',
                        name: 'Spin',
                        icon: 'mdi:autorenew',
                        device_class: 'enum',
                        options: SPINS.options,
                    },
                    soil: {
                        platform: 'sensor',
                        unique_id: '$deviceid-soil',
                        state_topic: '$this/soil',
                        name: 'Soil level',
                        icon: 'mdi:washing-machine',
                        device_class: 'enum',
                        options: SOIL_LEVELS.options,
                    },
                    extra_rinse: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-extra_rinse',
                        state_topic: '$this/extra_rinse',
                        name: 'Extra rinse',
                        icon: 'mdi:water-plus',
                    },
                    steam: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-steam',
                        state_topic: '$this/steam',
                        name: 'Steam',
                        icon: 'mdi:weather-fog',
                    },
                    turbowash: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-turbowash',
                        state_topic: '$this/turbowash',
                        name: 'TurboWash',
                        icon: 'mdi:rocket-launch',
                    },
                    energy: {
                        platform: 'sensor',
                        device_class: 'energy',
                        // resets to 0 when a cycle starts, which total_increasing treats as a new cycle
                        state_class: 'total_increasing',
                        unique_id: '$deviceid-energy',
                        state_topic: '$this/energy',
                        name: 'Energy',
                        unit_of_measurement: 'Wh',
                        icon: 'mdi:lightning-bolt',
                    },
                    remaining_time: {
                        platform: 'sensor',
                        unique_id: '$deviceid-remaining_time',
                        state_topic: '$this/remaining_time',
                        device_class: 'duration',
                        unit_of_measurement: 'min',
                        name: 'Remaining time',
                    },
                    initial_time: {
                        platform: 'sensor',
                        unique_id: '$deviceid-initial_time',
                        state_topic: '$this/initial_time',
                        device_class: 'duration',
                        unit_of_measurement: 'min',
                        name: 'Initial time',
                    },
                    reserve_time: {
                        platform: 'sensor',
                        unique_id: '$deviceid-reserve_time',
                        state_topic: '$this/reserve_time',
                        device_class: 'duration',
                        unit_of_measurement: 'min',
                        name: 'Delay remaining',
                        icon: 'mdi:timer-sand',
                    },
                    cycles: {
                        platform: 'sensor',
                        unique_id: '$deviceid-cycles',
                        state_topic: '$this/cycles',
                        // the cloud calls it TCLCount: washes since the last Tub Clean
                        name: 'Cycles since Tub Clean',
                        icon: 'mdi:counter',
                    },
                    remote_start: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-remote_start',
                        state_topic: '$this/remote_start',
                        name: 'Remote start',
                        icon: 'mdi:play-circle-outline',
                    },
                    door_lock: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-door_lock',
                        state_topic: '$this/door_lock',
                        name: 'Door lock',
                        device_class: 'lock',
                    },
                    door: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-door',
                        state_topic: '$this/door',
                        name: 'Door',
                        device_class: 'door',
                    },
                    set_course: {
                        platform: 'select',
                        unique_id: '$deviceid-set_course',
                        state_topic: '$this/set_course',
                        command_topic: '$this/set_course/set',
                        name: 'Set course',
                        icon: 'mdi:tune-vertical',
                        options: COURSE_OPTIONS,
                    },
                    set_temp: {
                        platform: 'select',
                        unique_id: '$deviceid-set_temp',
                        state_topic: '$this/set_temp',
                        command_topic: '$this/set_temp/set',
                        name: 'Set temperature',
                        icon: 'mdi:thermometer',
                        options: TEMPERATURES.options,
                    },
                    set_spin: {
                        platform: 'select',
                        unique_id: '$deviceid-set_spin',
                        state_topic: '$this/set_spin',
                        command_topic: '$this/set_spin/set',
                        name: 'Set spin',
                        icon: 'mdi:autorenew',
                        options: SPINS.options,
                    },
                    set_soil: {
                        platform: 'select',
                        unique_id: '$deviceid-set_soil',
                        state_topic: '$this/set_soil',
                        command_topic: '$this/set_soil/set',
                        name: 'Set soil level',
                        icon: 'mdi:washing-machine',
                        options: SOIL_LEVELS.options,
                    },
                    set_turbowash: {
                        platform: 'switch',
                        unique_id: '$deviceid-set_turbowash',
                        state_topic: '$this/set_turbowash',
                        command_topic: '$this/set_turbowash/set',
                        name: 'Set TurboWash',
                        icon: 'mdi:rocket-launch',
                    },
                    set_extra_rinse: {
                        platform: 'switch',
                        unique_id: '$deviceid-set_extra_rinse',
                        state_topic: '$this/set_extra_rinse',
                        command_topic: '$this/set_extra_rinse/set',
                        name: 'Set extra rinse',
                        icon: 'mdi:water-plus',
                    },
                    set_delay: {
                        platform: 'number',
                        unique_id: '$deviceid-set_delay',
                        state_topic: '$this/set_delay',
                        command_topic: '$this/set_delay/set',
                        name: 'Set delay start',
                        icon: 'mdi:clock-start',
                        device_class: 'duration',
                        unit_of_measurement: 'h',
                        min: 0,
                        max: DELAY_MAX_HOURS,
                        step: 1,
                    },
                },
            }),
        )
    }

    // The washer pushes a status record on power-up and on every change, unprompted, but after rethink
    // itself restarts nothing arrives until the washer next changes state. So shortly after start, if
    // no record has come in yet, ask for one. The delay keeps the request clear of a busy boot.
    //
    // The LG cloud sends TLVE5BB's longer request (F0ED112101000000180411120000) when the washer
    // reconnects through the bridge; these bytes are the shorter generic AABB request several other
    // handlers use (D30, RC90U2_WW, F3L7CYK5W_US_WIFI). Tested 2026-11-30: the washer answered within
    // 250 ms with a single-record (eb) envelope, which the LG cloud acked and decoded the same way this
    // handler does.
    start() {
        this.statusRequestTimer = setTimeout(() => {
            this.statusRequestTimer = undefined
            if (!this.haveStatus) this.send(Buffer.from(STATUS_REQUEST, 'hex'))
        }, this.statusRequestDelayMs)
    }

    drop() {
        if (this.statusRequestTimer !== undefined) {
            clearTimeout(this.statusRequestTimer)
            this.statusRequestTimer = undefined
        }
        super.drop()
    }

    processAABB(buf: Buffer) {
        if (buf[0] === CLASS_BYTE && buf[1] === FRAME_TYPE_EVENT && buf.length >= 4) {
            this.processEvent(buf.readUInt16BE(2))
            return
        }
        if (this.processLogRecord(buf)) return
        this.processEnvelopedStatus(buf, CLASS_BYTE, RECORD_LEN, this.processStatus)
    }

    // See LOG_RECORD_TYPE. The cloud acks these envelopes like status ones; that is done for all of
    // them before processAABB is reached.
    private processLogRecord(buf: Buffer) {
        if (buf.length < 13 || buf[0] !== CLASS_BYTE || buf[1] !== 0x0a || buf.readUInt16BE(9) !== LOG_RECORD_TYPE)
            return false
        const record = buf.subarray(13, 13 + buf.readUInt16BE(11))
        if (record.length === LOG_DOOR.length + 1 && record.subarray(0, LOG_DOOR.length).equals(LOG_DOOR))
            this.publishProperty('door', record[LOG_DOOR.length] === DOOR_OPEN ? 'ON' : 'OFF')
        return true
    }

    private processEvent(code: number) {
        const eventType = NOTIFICATIONS.map(code)
        if (eventType === undefined) {
            if (code !== EVENT_REMOTE_START_ON && code !== EVENT_REMOTE_START_OFF)
                this.log('undecoded event', code.toString(16))
            return
        }
        // Not retained, and not through the deduplicating publishProperty: each one is a new event, and
        // HA would replay a retained one as if it had just happened.
        this.HA.publishProperty(this.id, 'notification', JSON.stringify({ event_type: eventType }), { retain: false })
    }

    private processStatus(s: Buffer) {
        this.haveStatus = true
        const soil = s[1]
        const temp = s[2]
        const spin = s[4]
        const course = s[5]
        // Times are big-endian like the energy counter at 17..18, whose readings crossed 0xff in step
        // with the cloud. The times' high bytes (13, 15) have only ever been 0. TLVE5BB reads them
        // little-endian at 14/16, which gives the same result while they stay below 256 minutes.
        const reserve = s.readUInt16BE(11)
        const remaining = s.readUInt16BE(13)
        const initial = s.readUInt16BE(15)
        const error = s[19]
        const state = s[21]
        // s[22] is the state this record supersedes (the cloud's preState)
        const cycles = s[28]
        const flags = s[37]
        const doorLock = s[38]
        const options = s[39]
        // 0x10 set with the cloud's STEAM_ON (Allergy Care, Baby Wear) and clear with STEAM_OFF
        const steam = s[35] & 0x10 ? 1 : 0
        const turbowash = s[34] & 0x20 ? 1 : 0

        this.publishProperty('power', state ? 'ON' : 'OFF')
        this.publishProperty('status', STATUS.map(state))
        this.publishProperty('error_message', ERRORS.map(error)) // publish message before set error state
        this.publishProperty('error', error ? 'ON' : 'OFF')

        if (course === COURSE_DOWNLOADED) {
            const code = s[DOWNLOADED_PROGRAM_OFFSET]
            const program = DOWNLOADED_PROGRAMS.map(code)
            if (program === undefined) this.log('undecoded downloaded program', code.toString(16))
            this.publishProperty('course', 'Downloaded program')
            this.publishProperty('downloaded_program', program)
        } else {
            const name = COURSES.map(course)
            if (name === undefined) this.log('undecoded course', course.toString(16))
            this.publishProperty('course', name)
            this.publishProperty('downloaded_program', undefined)
        }

        this.publishProperty('temp', TEMPERATURES.map(temp))
        this.publishProperty('spin', SPINS.map(spin))
        this.publishProperty('soil', SOIL_LEVELS.map(soil))
        this.publishProperty('extra_rinse', options & 0x40 ? 'ON' : 'OFF')
        this.publishProperty('steam', steam ? 'ON' : 'OFF')
        this.publishProperty('turbowash', turbowash ? 'ON' : 'OFF')
        // The cycle's energy (the cloud's courseSpendPower) in Wh: a Quick Wash ended at 0x0016, and the
        // LG app reported 22 Wh for it (2026-11-30).
        this.publishProperty('energy', s.readUInt16BE(17))
        this.publishProperty('remaining_time', remaining)
        this.publishProperty('initial_time', initial)
        // The Delay Start still to run, in minutes: 120 right after a 2-hour delay was set (2026-11-30)
        this.publishProperty('reserve_time', reserve)
        this.publishProperty('cycles', cycles)
        // Other bits of s[37]: 0x80 Add Garment, 0x40 drum light, 0x01 always set.
        this.publishProperty('remote_start', flags & 0x10 ? 'ON' : 'OFF')
        // HA's lock class reads ON as unlocked
        this.publishProperty('door_lock', doorLock ? 'OFF' : 'ON')

        const downloaded = course === COURSE_DOWNLOADED
        this.reported = {
            course,
            program: downloaded ? s[DOWNLOADED_PROGRAM_OFFSET] : 0,
            base: downloaded ? s[20] : 0,
            soil,
            temp,
            spin,
            extra_rinse: options & 0x40 ? 1 : 0,
            steam,
            turbowash,
        }
        this.publishSettings()
    }

    private setting(prop: keyof typeof this.reported) {
        return this.pending.get(prop) ?? this.reported[prop]
    }

    private publishSettings() {
        const course = this.setting('course')
        this.publishProperty(
            'set_course',
            course === COURSE_DOWNLOADED ? DOWNLOADED_PROGRAMS.map(this.setting('program')) : COURSES.map(course),
        )
        this.publishProperty('set_temp', TEMPERATURES.map(this.setting('temp')))
        this.publishProperty('set_spin', SPINS.map(this.setting('spin')))
        this.publishProperty('set_soil', SOIL_LEVELS.map(this.setting('soil')))
        this.publishProperty('set_extra_rinse', this.setting('extra_rinse') ? 'ON' : 'OFF')
        this.publishProperty('set_turbowash', this.setting('turbowash') ? 'ON' : 'OFF')
        this.publishProperty('set_delay', this.delayHours)
    }

    private command(fields: number[][]) {
        return Buffer.from([...COMMAND_HEADER, fields.length, ...fields.flat()])
    }

    /**
     * The field list the LG app sends for Start, in the app's order. Reproduces, byte for byte, the
     * app starting Normal with Extra Rinse on (captured 2026-11-29) and starting a downloaded Sweat
     * Stain (2026-11-30), which puts the programme, course 0xff, the 0x81 flag and the base course
     * first, and the app setting a 2-hour Delay Start (2026-11-30). The washer only accepts it with
     * Remote Start enabled on the panel.
     */
    private programmeCommand() {
        const course = this.setting('course')
        const head =
            course === COURSE_DOWNLOADED
                ? [
                      [FIELD_DOWNLOADED_PROGRAM, this.setting('program')],
                      [FIELD_COURSE, COURSE_DOWNLOADED],
                      [FIELD_DOWNLOAD_FLAG, DOWNLOAD_FLAG],
                      [FIELD_BASE_COURSE, this.setting('base')],
                  ]
                : [[FIELD_COURSE, course]]
        return this.command([
            ...head,
            [FIELD_SOIL, this.setting('soil')],
            [FIELD_TEMP, this.setting('temp')],
            [FIELD_SPIN, this.setting('spin')],
            [0x22, 0],
            [FIELD_EXTRA_RINSE, this.setting('extra_rinse')],
            ...OPTION_FIELDS.map((id) => [id, this.optionValue(id)]),
            [FIELD_DELAY, ...twoBytes(this.delayHours * 60)],
            [FIELD_OPERATION, OPERATION_START],
        ])
    }

    private optionValue(id: number) {
        if (id === FIELD_STEAM) return this.setting('steam')
        if (id === FIELD_TURBOWASH) return this.setting('turbowash')
        return 0
    }

    setProperty(prop: string, mqttValue: string) {
        if (prop === 'power') {
            if (mqttValue === 'ON') this.send(this.command([[FIELD_POWER, 1]]))
            else if (mqttValue === 'OFF') this.send(this.command([[FIELD_POWER, 0]]))
            return
        }

        if (prop === 'pause') {
            this.send(this.command([[FIELD_OPERATION, OPERATION_PAUSE]]))
            return
        }

        if (prop === 'run_programme') {
            const program = this.setting('program')
            if (this.setting('course') === COURSE_DOWNLOADED && !PROGRAM_DEFAULTS[program]) {
                this.log('unknown downloaded program, not starting', program.toString(16))
                return
            }
            this.send(this.programmeCommand())
            // The washer is now the authority on what runs; let the entities follow it again. A delay
            // is for this start only, as in the app.
            this.pending.clear()
            this.delayHours = 0
            this.publishSettings()
            return
        }

        if (prop === 'set_course') {
            const program = DOWNLOADED_PROGRAMS.unmap(mqttValue)
            const course = COURSES.unmap(mqttValue)
            if (program !== undefined) {
                // as the app does: the programme's own defaults replace any settings staged before
                this.pending.set('course', COURSE_DOWNLOADED)
                this.pending.set('program', program)
                for (const [key, value] of Object.entries(PROGRAM_DEFAULTS[program])) this.pending.set(key, value)
                // the app sent TurboWash off with every programme
                this.pending.set('turbowash', 0)
            } else if (course !== undefined && COURSE_DEFAULTS[course]) {
                // as the panel does: the course's own defaults replace any settings staged before
                this.pending.set('course', course)
                for (const [key, value] of Object.entries(COURSE_DEFAULTS[course])) this.pending.set(key, value)
                this.pending.set('extra_rinse', 0)
                // Steam has only been seen with downloaded programmes; don't carry it over to a dial course
                this.pending.set('steam', 0)
            }
            this.publishSettings()
            return
        }

        const table: Record<string, Enum<string>> = {
            set_temp: TEMPERATURES,
            set_spin: SPINS,
            set_soil: SOIL_LEVELS,
        }
        if (prop in table) {
            const code = table[prop].unmap(mqttValue)
            if (code !== undefined) this.pending.set(prop.slice(4), code)
            this.publishSettings()
            return
        }

        if (prop === 'set_delay') {
            const hours = Math.round(Number(mqttValue))
            if (hours >= 0 && hours <= DELAY_MAX_HOURS) this.delayHours = hours
            this.publishSettings()
            return
        }

        if (prop === 'set_extra_rinse' || prop === 'set_turbowash') {
            if (mqttValue === 'ON' || mqttValue === 'OFF') this.pending.set(prop.slice(4), mqttValue === 'ON' ? 1 : 0)
            this.publishSettings()
        }
    }
}
