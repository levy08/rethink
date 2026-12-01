import HADevice from './base'
import { Device as Thinq2Device } from '../thinq2/device'
import { type Connection } from '../homeassistant'
import { type Metadata } from '../thinq'
import { allowExtendedType } from '@/util/casting'
import AABBDevice from './aabb_device'
import { Enum } from '@/util/enum'

// LG WashTower dryer, thinq2 deviceType 222 (modelJson: "US WT24 Dryer"), the dryer half of the
// WKHC152HWA. It speaks the same AABB dialect as its washer, T_VA_Y___W.B__EEUS: enveloped status
// records (here 42 bytes, class byte 0x34, the dryer unit's byte in WTL_FXU_BDV_NA_01 too) and
// F0 E5 commands. Every offset and code below was matched against the LG cloud's own decoding while
// bridged, from the dryer's real traffic on 2026-11-30.

const CLASS_BYTE = 0x34
const RECORD_LEN = 42

// The dryer raises the LG app's push notifications itself, as 34 72 <code16> 00 frames, like the
// washer: 0000 as a cycle ended (2026-11-30). Its "laundry not removed" reminder is taken to be the
// washer's 0190, as the model JSON gives both the same PUSH_WM_LAUNDRY_COLLECTION group (22103); it
// has not been seen from the dryer yet. 00c9 and 00c8 come with Remote Start being turned on and off,
// which the status record already reports, so they aren't events here.
const FRAME_TYPE_EVENT = 0x72
const NOTIFICATIONS = Enum.of({
    cycle_complete: 0x0000,
    laundry_not_removed: 0x0190,
})
const EVENT_REMOTE_START_OFF = 0x00c8
const EVENT_REMOTE_START_ON = 0x00c9

// Besides status records (inner type 00 EC/EB), the dryer's envelopes carry log records under inner
// type 01 03. The 19-byte one starting 10 0b 01 05 10 comes whenever the door is opened or closed,
// powered on or off, with the door in its last byte: 1 open, 0 closed (the reverse of the washer's).
// Seen 2026-11-30 over four openings and closings, three with the dryer off and one on. Nothing
// reports the door's position until it next moves.
const LOG_RECORD_TYPE = 0x0103
const LOG_DOOR = Buffer.from('100b010510', 'hex')
const LOG_DOOR_LEN = 19
const DOOR_OPEN = 1

const DRY_LEVEL_OFFSET = 1
const ENERGY_MODE_OFFSET = 2
const TIME_DRY_PRESET_OFFSET = 4 // timeDry: TIMEDRY_30 = 2 while Dry Time is at its 30-minute default
const COURSE_OFFSET = 5
const REMAINING_TIME_OFFSET = 9 // 16-bit
const INITIAL_TIME_OFFSET = 11 // 16-bit
// The Delay Start still to run, in minutes: 180 right after the app set a 3-hour delay (2026-11-30)
const DELAY_OFFSET = 7 // 16-bit
const STATE_OFFSET = 13
const ERROR_OFFSET = 15
// 14 is the state the record supersedes (the cloud's preState); 27 & 0x80 Wi-Fi connected.
// The cycle's energy (the cloud's courseSpendPower) in Wh: a 30-minute Dry Time ended at 0x00f5, and
// the LG app reported 245 Wh for it (2026-11-30). It resets when a cycle starts.
const ENERGY_OFFSET = 17 // 16-bit
const BASE_COURSE_OFFSET = 20
const OPTIONS_OFFSET = 24
const FLAGS_OFFSET = 26
const DOWNLOADED_PROGRAM_OFFSET = 31

const OPTION_WRINKLE_CARE = 0x08
const OPTION_DRUM_LIGHT = 0x20
const FLAG_DOOR_LOCK = 0x01
const FLAG_REMOTE_START = 0x40 // the dryer also sets this itself when a cycle starts from the panel

// modelJson's state indices, labelled as the LG app shows them (this model's en-US language pack).
// The pack's sentences for END ("The cycle has been finished.") and ERROR ("Product requires
// attention") are shortened, and codes the pack labels alike share a name.
const STATUS = Enum.of({
    Off: 0,
    Standby: 1,
    Drying: [7, 2], // DRYING, RUNNING
    Paused: 3,
    End: [4, 22, 26], // END, END_REMOTE_MAINTAIN_ON, DEHUMIDIFICATION_END
    Error: 5,
    'Smart Diagnosis in Progress': 6,
    Cooling: 8,
    'Anti Crease': 9,
    'Delay Set': [10, 12], // RESERVED, SPINREERVE (sic)
    'Detecting Load Level': [14, 11], // DETECTING, DELAYLOAD
    'Auto test': 13,
    Steam: 15,
    'Clothing Recognition': 16,
    'Condenser Cleaning': 17,
    'Bedding Brushing': 18,
    Refreshing: 19,
    Sanitizing: 20, // ALLERGYCARE
    'Condenser Caring': 21,
    'Prepare to Dry': 23,
    KeepFresh: 24, // LAUNDRYCARE, "KeepFresh is on"
    Dehumidification: 25,
    'Waiting to be completed': 27,
})

// modelJson's error indices, with the codes the dryer displays (language pack). Byte 15 was located by
// sending records to the cloud: 0x14 came back as ERROR_F1, 0x01 as ERROR_TE1, 0x10 as ERROR_DOOR and
// 0x2c as ERROR_PS. Descriptions follow modelJson's names (DRAINMOTOR, EMPTYWATER, NOFILTER, ...).
const ERRORS = Enum.of({
    OK: 0,
    'Temperature sensor error (TE1)': 1,
    'Temperature sensor error (TE2)': 2,
    'Drain motor error (OE)': 14,
    'Water container empty error': 15,
    'Door open error (dE1)': 16,
    'Filter missing (IF)': 18,
    'Unknown error (F1)': 20,
    'Locked motor error (LE2)': 21,
    'Unknown error (AE)': 22,
    'Locked motor error (LE1)': 31,
    'Door sensor error (dE4)': 38,
    'Door lock error (dE2)': 43,
    'Unknown error (PS)': 44,
})

// The dial's courses, each confirmed by turning the dial to it; names from the language pack.
const COURSES = Enum.of({
    'Not selected': 0,
    Normal: 0x07,
    Bedding: 0x04,
    Delicates: 0x0a,
    'Small Load': 0x09, // QUICKDRY
    'Heavy Duty': 0x11, // POWER
    'Condenser Care': 0x12,
    'Dry Time': 0x15, // TIMEDRY
})

// Byte 5 reads 0xff while a downloaded programme is selected; byte 31 then holds the programme and
// byte 20 the course it is built on. For the dial courses byte 20 repeats byte 5 and byte 31 is 0.
const COURSE_DOWNLOADED = 0xff
const COURSE_DRY_TIME = 0x15

// Dry Time's minutes: modelJson's moreLessTime range, in the panel's More/Less Time steps
const DRY_TIME_MIN = 30
const DRY_TIME_MAX = 180
const DRY_TIME_STEP = 5

// Byte 31's codes for the programmes the app offers ("Send to Dryer", all 20 captured 2026-11-30),
// named as in the language pack. modelJson also lists Perm. Press, which the app does not offer.
const DOWNLOADED_PROGRAMS = Enum.of({
    Towels: 0x87,
    'Rainy Days': 0x69,
    'Easy Ironing': 0x6e,
    'Super Dry': 0x6f,
    'Minimize Wrinkles': 0x72,
    'Shoes / Fabric Doll': 0x73,
    'Power Dry': 0x82, // ANTIBACTERIAL
    Lingerie: 0x6d,
    Sportswear: 0x81,
    'Air Dry': 0x85,
    'Drum Care': 0x99,
    'Rack Dry': 0x8c,
    Blanket: 0x67,
    'Blanket Refresh': 0x68,
    'Single Garments': 0x6a,
    'Big Size Item': 0x71,
    'Full Size Load': 0x75,
    Wool: 0x8f, // WOOL_DELICATE
    Deodorization: 0x6b,
    'Economic Dry': 0x70,
})

// What the app sends for each programme: its base course (byte 20, field 0c) and its default dry
// level, energy mode and Wrinkle Care. Choosing a programme in HA stages these, as the app does.
type ProgramDefaults = { base: number; dry_level: number; energy_mode: number; wrinkle_care: number }
const PROGRAM_DEFAULTS: Record<number, ProgramDefaults> = {
    0x87: { base: 0x02, dry_level: 0, energy_mode: 2, wrinkle_care: 0 }, // Towels: TOWELS
    0x69: { base: 0x0e, dry_level: 0, energy_mode: 3, wrinkle_care: 0 }, // Rainy Days: WARMAIR
    0x6e: { base: 0x07, dry_level: 1, energy_mode: 3, wrinkle_care: 0 }, // Easy Ironing: NORMAL
    0x6f: { base: 0x07, dry_level: 5, energy_mode: 3, wrinkle_care: 0 }, // Super Dry: NORMAL
    0x72: { base: 0x07, dry_level: 3, energy_mode: 3, wrinkle_care: 1 }, // Minimize Wrinkles: NORMAL
    0x73: { base: 0x0c, dry_level: 0, energy_mode: 2, wrinkle_care: 0 }, // Shoes / Fabric Doll: RACKDRY
    0x82: { base: 0x10, dry_level: 0, energy_mode: 3, wrinkle_care: 0 }, // Power Dry: ALLERGYCARE
    0x6d: { base: 0x0a, dry_level: 3, energy_mode: 3, wrinkle_care: 0 }, // Lingerie: DELICATES
    0x81: { base: 0x08, dry_level: 0, energy_mode: 2, wrinkle_care: 0 }, // Sportswear: SPORTWEAR
    0x85: { base: 0x0d, dry_level: 0, energy_mode: 0, wrinkle_care: 0 }, // Air Dry: COOLAIR
    0x99: { base: 0x13, dry_level: 0, energy_mode: 3, wrinkle_care: 0 }, // Drum Care: TUBCLEAN
    0x8c: { base: 0x0c, dry_level: 0, energy_mode: 2, wrinkle_care: 0 }, // Rack Dry: RACKDRY
    0x67: { base: 0x04, dry_level: 0, energy_mode: 3, wrinkle_care: 0 }, // Blanket: BEDDING
    0x68: { base: 0x01, dry_level: 0, energy_mode: 3, wrinkle_care: 0 }, // Blanket Refresh: REFRESH
    0x6a: { base: 0x0e, dry_level: 0, energy_mode: 3, wrinkle_care: 0 }, // Single Garments: WARMAIR
    0x71: { base: 0x04, dry_level: 0, energy_mode: 3, wrinkle_care: 0 }, // Big Size Item: BEDDING
    0x75: { base: 0x07, dry_level: 5, energy_mode: 3, wrinkle_care: 0 }, // Full Size Load: NORMAL
    0x8f: { base: 0x0b, dry_level: 0, energy_mode: 2, wrinkle_care: 0 }, // Wool: WOOL
    0x6b: { base: 0x01, dry_level: 0, energy_mode: 3, wrinkle_care: 0 }, // Deodorization: REFRESH
    0x70: { base: 0x07, dry_level: 3, energy_mode: 2, wrinkle_care: 0 }, // Economic Dry: NORMAL
}

// Each dial course's defaults, from modelJson's Course table (its function defaults), which match
// what the panel showed when the dial was turned to each. Choosing a course in HA stages these, as
// the panel and app do. They matter: with energy mode 0 the dryer runs without heat (Dry Time started
// that way ran in COOLING, 2026-11-30).
type CourseDefaults = { dry_level: number; energy_mode: number }
const COURSE_DEFAULTS: Record<number, CourseDefaults> = {
    0x07: { dry_level: 3, energy_mode: 2 }, // Normal
    0x04: { dry_level: 0, energy_mode: 3 }, // Bedding
    0x0a: { dry_level: 3, energy_mode: 3 }, // Delicates
    0x09: { dry_level: 0, energy_mode: 3 }, // Small Load
    0x11: { dry_level: 0, energy_mode: 2 }, // Heavy Duty
    0x12: { dry_level: 0, energy_mode: 3 }, // Condenser Care
    0x15: { dry_level: 0, energy_mode: 2 }, // Dry Time, 30 minutes
}

// Set course offers the dial courses and the downloadable programmes in one list.
const COURSE_OPTIONS = [...COURSES.options, ...DOWNLOADED_PROGRAMS.options]

// modelJson's dryLevel indices, named as on the panel (DAMPDRY, IRON, VERYDRY).
const DRY_LEVELS = Enum.of({
    'Not selected': 0,
    Damp: 1,
    Normal: 3,
    Very: 5,
})

// modelJson's ecoHybrid indices with the language pack's names, which the panel's Dry Mode button
// matches: ECOHYBRID_NORMAL is "Energy Saver" and ECOHYBRID_TURBO "Normal". The panel only offers
// those two; ECO ("Energy") has not been seen. Air Dry runs with none.
const ENERGY_MODES = Enum.of({
    'Not selected': 0,
    Energy: 1,
    'Energy Saver': 2,
    Normal: 3,
})

// Commands are F0 E5 00 02 01 FF <field count> followed by (field id, value) pairs, every value one
// byte except 0x7f's two, as on the washer. The dryer acks with 34 00 E5 00 and then answers 34 E6
// with a result byte per field (00 changed, 11 already so) and its new status record.
const COMMAND_HEADER = [0xf0, 0xe5, 0x00, 0x02, 0x01, 0xff]

const FIELD_POWER = 0x02
const FIELD_OPERATION = 0x03
const FIELD_COURSE = 0x0a
const FIELD_DRY_LEVEL = 0x1e
const FIELD_ENERGY_MODE = 0x1f
const FIELD_WRINKLE_CARE = 0x0f
// Two-byte: Dry Time's minutes. The app sent 0x0032 for 50 minutes (2026-11-30), and 0 for every
// other course.
const FIELD_DRY_TIME = 0x70
// Only sent for a downloaded programme, in the app's order: 16 = the programme (byte 31's code),
// 0b = 0x80 (meaning unknown; the washer's app sends 0x81), course 0a = 0xff, 0c = its base course.
const FIELD_DOWNLOADED_PROGRAM = 0x16
const FIELD_DOWNLOAD_FLAG = 0x0b
const FIELD_BASE_COURSE = 0x0c
const DOWNLOAD_FLAG = 0x80

const OPERATION_START = 0x01
const OPERATION_PAUSE = 0x02

// The option fields the app sends after dry level, in its order. 0f is Wrinkle Care; 34 and 3f have
// only ever been sent as 0 (no programme turned them on), so they are sent as 0 here too.
const OPTION_FIELDS = [0x34, 0x3f, FIELD_WRINKLE_CARE]

// See start(): sent once, a little after rethink starts, if the dryer has not reported by then.
const STATUS_REQUEST = 'F0ED1121010000001800'
const STATUS_REQUEST_DELAY_MS = 10_000

// Delay Start, two bytes big-endian, in minutes, as on the washer: the app sent 00 B4 for a 3-hour
// delay (2026-11-30), after which the dryer reported state Delay Set and 180 at bytes 7..8. The app
// offers whole hours, 1 to 19 (modelJson's reserveTimeHour range); 0 starts at once.
const FIELD_DELAY = 0x7f
const DELAY_MAX_HOURS = 19

function twoBytes(field: number, value: number) {
    return [[field, value >> 8, value & 0xff]]
}

export default class Device extends AABBDevice {
    // Starting a programme is one compound command, so the settings chosen in HA are held here until
    // Run programme is pressed, each defaulting to what the dryer last reported (as on the washer).
    private pending = new Map<string, number>()
    // program and base are the downloaded programme the dryer holds (bytes 31 and 20), while course
    // reads 0xff
    private reported = {
        course: 0,
        program: 0,
        base: 0,
        dry_level: 0,
        energy_mode: 0,
        wrinkle_care: 0,
        dry_time: DRY_TIME_MIN,
    }
    // Delay Start in hours, staged like the settings above but not reported back by the dryer
    // (bytes 7..8 count the delay down instead), so it simply holds until Run programme sends it.
    private delayHours = 0
    private haveStatus = false
    statusRequestDelayMs = STATUS_REQUEST_DELAY_MS // overridable for tests
    private statusRequestTimer: ReturnType<typeof setTimeout> | undefined

    constructor(HA: Connection, thinq: Thinq2Device, meta: Metadata) {
        // The LG cloud acks every envelope this dryer sends (f0 00 0a 04 <seq>), so rethink does too.
        super(HA, thinq, true)
        this.setConfig(
            allowExtendedType({
                ...HADevice.config(meta, { name: 'LG Dryer' }),
                components: {
                    power: {
                        platform: 'switch',
                        unique_id: '$deviceid-power',
                        state_topic: '$this/power',
                        command_topic: '$this/power/set',
                        name: '',
                        icon: 'mdi:tumble-dryer',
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
                    dry_level: {
                        platform: 'sensor',
                        unique_id: '$deviceid-dry_level',
                        state_topic: '$this/dry_level',
                        name: 'Dry level',
                        icon: 'mdi:water-percent',
                        device_class: 'enum',
                        options: DRY_LEVELS.options,
                    },
                    energy_mode: {
                        platform: 'sensor',
                        unique_id: '$deviceid-energy_mode',
                        state_topic: '$this/energy_mode',
                        name: 'Dry mode',
                        icon: 'mdi:leaf',
                        device_class: 'enum',
                        options: ENERGY_MODES.options,
                    },
                    wrinkle_care: {
                        platform: 'binary_sensor',
                        unique_id: '$deviceid-wrinkle_care',
                        state_topic: '$this/wrinkle_care',
                        name: 'Wrinkle care',
                        icon: 'mdi:tshirt-crew-outline',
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
                    notification: {
                        platform: 'event',
                        unique_id: '$deviceid-notification',
                        state_topic: '$this/notification',
                        name: 'Notification',
                        icon: 'mdi:bell-ring-outline',
                        event_types: NOTIFICATIONS.options,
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
                    set_dry_level: {
                        platform: 'select',
                        unique_id: '$deviceid-set_dry_level',
                        state_topic: '$this/set_dry_level',
                        command_topic: '$this/set_dry_level/set',
                        name: 'Set dry level',
                        icon: 'mdi:water-percent',
                        options: DRY_LEVELS.options,
                    },
                    set_energy_mode: {
                        platform: 'select',
                        unique_id: '$deviceid-set_energy_mode',
                        state_topic: '$this/set_energy_mode',
                        command_topic: '$this/set_energy_mode/set',
                        name: 'Set dry mode',
                        icon: 'mdi:leaf',
                        options: ENERGY_MODES.options,
                    },
                    set_dry_time: {
                        platform: 'number',
                        unique_id: '$deviceid-set_dry_time',
                        state_topic: '$this/set_dry_time',
                        command_topic: '$this/set_dry_time/set',
                        name: 'Set dry time',
                        icon: 'mdi:timer-outline',
                        device_class: 'duration',
                        unit_of_measurement: 'min',
                        min: DRY_TIME_MIN,
                        max: DRY_TIME_MAX,
                        step: DRY_TIME_STEP,
                    },
                    set_wrinkle_care: {
                        platform: 'switch',
                        unique_id: '$deviceid-set_wrinkle_care',
                        state_topic: '$this/set_wrinkle_care',
                        command_topic: '$this/set_wrinkle_care/set',
                        name: 'Set wrinkle care',
                        icon: 'mdi:tshirt-crew-outline',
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

    // The dryer pushes a status record on power-up and on every change, unprompted, but after rethink
    // itself restarts nothing arrives until the dryer next changes state. So shortly after start, if
    // no record has come in yet, ask for one; the delay keeps the request clear of a busy boot. The LG
    // cloud sends TLVE5BB's longer request (F0ED112101000000180411120000) when the dryer reconnects
    // through the bridge; this is the shorter generic one the washer answers too. Tested 2026-11-30:
    // the dryer answered within 250 ms with a single-record (eb) envelope, which the LG cloud acked.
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
        if (record.length === LOG_DOOR_LEN && record.subarray(0, LOG_DOOR.length).equals(LOG_DOOR))
            this.publishProperty('door', record[LOG_DOOR_LEN - 1] === DOOR_OPEN ? 'ON' : 'OFF')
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
        const course = s[COURSE_OFFSET]
        const state = s[STATE_OFFSET]
        const options = s[OPTIONS_OFFSET]
        const flags = s[FLAGS_OFFSET]
        const downloaded = course === COURSE_DOWNLOADED

        this.publishProperty('power', state ? 'ON' : 'OFF')
        this.publishProperty('status', STATUS.map(state))
        const error = s[ERROR_OFFSET]
        this.publishProperty('error_message', ERRORS.map(error)) // publish message before set error state
        this.publishProperty('error', error ? 'ON' : 'OFF')

        if (downloaded) {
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

        this.publishProperty('dry_level', DRY_LEVELS.map(s[DRY_LEVEL_OFFSET]))
        this.publishProperty('energy_mode', ENERGY_MODES.map(s[ENERGY_MODE_OFFSET]))
        this.publishProperty('wrinkle_care', options & OPTION_WRINKLE_CARE ? 'ON' : 'OFF')
        // The highest seen is 210 (Power Dry); read as 16-bit like the washer's, whose times are too.
        this.publishProperty('energy', s.readUInt16BE(ENERGY_OFFSET))
        this.publishProperty('remaining_time', s.readUInt16BE(REMAINING_TIME_OFFSET))
        this.publishProperty('initial_time', s.readUInt16BE(INITIAL_TIME_OFFSET))
        this.publishProperty('reserve_time', s.readUInt16BE(DELAY_OFFSET))
        this.publishProperty('remote_start', flags & FLAG_REMOTE_START ? 'ON' : 'OFF')
        // HA's lock class reads ON as unlocked
        this.publishProperty('door_lock', flags & FLAG_DOOR_LOCK ? 'OFF' : 'ON')
        // not published: s[TIME_DRY_PRESET_OFFSET], options & OPTION_DRUM_LIGHT, and byte 16, which
        // follows the kind of programme (0 with a dry level, 2 timed, 1 refresh, 5 air dry) but which
        // the cloud never reports

        this.reported = {
            course,
            program: downloaded ? s[DOWNLOADED_PROGRAM_OFFSET] : 0,
            base: downloaded ? s[BASE_COURSE_OFFSET] : 0,
            dry_level: s[DRY_LEVEL_OFFSET],
            energy_mode: s[ENERGY_MODE_OFFSET],
            wrinkle_care: options & OPTION_WRINKLE_CARE ? 1 : 0,
            // while Dry Time is selected its set time is the initial time; otherwise keep the last one
            dry_time: course === COURSE_DRY_TIME ? s.readUInt16BE(INITIAL_TIME_OFFSET) : this.reported.dry_time,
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
        this.publishProperty('set_dry_level', DRY_LEVELS.map(this.setting('dry_level')))
        this.publishProperty('set_energy_mode', ENERGY_MODES.map(this.setting('energy_mode')))
        this.publishProperty('set_wrinkle_care', this.setting('wrinkle_care') ? 'ON' : 'OFF')
        this.publishProperty('set_dry_time', this.setting('dry_time'))
        this.publishProperty('set_delay', this.delayHours)
    }

    private command(fields: number[][]) {
        return Buffer.from([...COMMAND_HEADER, fields.length, ...fields.flat()])
    }

    /**
     * The field list the LG app sends for Start, in its order. Reproduces, byte for byte, the app
     * starting Normal with dry level and energy mode changed, and Dry Time at 50 minutes (captured
     * 2026-11-30), and a 3-hour Delay Start (2026-11-30). For a downloaded
     * programme the app's "Send to Dryer" field order is used, followed by Start. The dryer only
     * accepts it with Remote Start enabled on the panel.
     */
    private programmeCommand() {
        const course = this.setting('course')
        const head =
            course === COURSE_DOWNLOADED
                ? [
                      [FIELD_DOWNLOADED_PROGRAM, this.setting('program')],
                      [FIELD_DOWNLOAD_FLAG, DOWNLOAD_FLAG],
                      [FIELD_COURSE, COURSE_DOWNLOADED],
                      [FIELD_BASE_COURSE, this.setting('base')],
                  ]
                : [[FIELD_COURSE, course]]
        return this.command([
            ...head,
            [FIELD_ENERGY_MODE, this.setting('energy_mode')],
            [FIELD_DRY_LEVEL, this.setting('dry_level')],
            ...OPTION_FIELDS.map((id) => [id, id === FIELD_WRINKLE_CARE ? this.setting('wrinkle_care') : 0]),
            ...twoBytes(FIELD_DRY_TIME, course === COURSE_DRY_TIME ? this.setting('dry_time') : 0),
            ...twoBytes(FIELD_DELAY, this.delayHours * 60),
            [FIELD_OPERATION, OPERATION_START],
        ])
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
            const course = this.setting('course')
            const program = this.setting('program')
            if (course === COURSE_DOWNLOADED ? !PROGRAM_DEFAULTS[program] : !course) {
                this.log('no known course selected, not starting', course.toString(16), program.toString(16))
                return
            }
            this.send(this.programmeCommand())
            // The dryer is now the authority on what runs; let the entities follow it again. A delay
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
            } else if (course !== undefined && COURSE_DEFAULTS[course]) {
                // as the panel does: the course's own defaults replace any settings staged before
                this.pending.set('course', course)
                for (const [key, value] of Object.entries(COURSE_DEFAULTS[course])) this.pending.set(key, value)
                this.pending.set('wrinkle_care', 0)
                if (course === COURSE_DRY_TIME) this.pending.set('dry_time', DRY_TIME_MIN)
            }
            this.publishSettings()
            return
        }

        const table: Record<string, Enum<string>> = {
            set_dry_level: DRY_LEVELS,
            set_energy_mode: ENERGY_MODES,
        }
        if (prop in table) {
            const code = table[prop].unmap(mqttValue)
            if (code !== undefined) this.pending.set(prop.slice(4), code)
            this.publishSettings()
            return
        }

        if (prop === 'set_dry_time') {
            const minutes = Math.round(Number(mqttValue) / DRY_TIME_STEP) * DRY_TIME_STEP
            if (minutes >= DRY_TIME_MIN && minutes <= DRY_TIME_MAX) this.pending.set('dry_time', minutes)
            this.publishSettings()
            return
        }

        if (prop === 'set_delay') {
            const hours = Math.round(Number(mqttValue))
            if (hours >= 0 && hours <= DELAY_MAX_HOURS) this.delayHours = hours
            this.publishSettings()
            return
        }

        if (prop === 'set_wrinkle_care') {
            if (mqttValue === 'ON' || mqttValue === 'OFF') this.pending.set('wrinkle_care', mqttValue === 'ON' ? 1 : 0)
            this.publishSettings()
        }
    }
}
