/**
 * Multi-step emergency blood request conversation flow (FSM).
 *
 * Steps:
 *  1. hospital            — inline dropdown from seeded hospitals
 *  2. blood_type          — 8 inline buttons or typed blood type
 *  3. units               — integer 1..20 (quick buttons or typed)
 *  4. urgency             — critical / urgent / routine buttons
 *  5. requester_location  — mandatory GPS pin (used for non-hospital spam check)
 *  6. patient_ref         — patient name / ward (internal dedup only)
 *  7. slip_photo          — optional requisition slip photo (unverified only)
 *  8. completed / aborted
 */

import type {
  InboundMessage,
  OutboundAction,
  OutboundMessage,
  PlatformId,
} from '../adapters/port.js';
import { parseBloodType, renderBloodType } from '../domain/bloodType.js';
import type { Hospital, HospitalId } from '../domain/entities.js';
import {
  BLOOD_TYPES,
  type BloodType,
  type Platform,
  type Urgency,
} from '../domain/types.js';
import { MAX_UNITS, MIN_UNITS } from '../services/request.js';

export type RequestFlowStep =
  | 'hospital'
  | 'blood_type'
  | 'units'
  | 'urgency'
  | 'requester_location'
  | 'patient_ref'
  | 'requester_contact'
  | 'slip_photo'
  | 'completed'
  | 'aborted';

export interface RequestFlowSession {
  readonly platform: Platform;
  readonly senderId: PlatformId;
  readonly trusted: boolean;
  readonly step: RequestFlowStep;
  readonly hospitalId?: HospitalId;
  readonly bloodType?: BloodType;
  readonly unitsNeeded?: number;
  readonly urgency?: Urgency;
  readonly requesterLocation?: {
    readonly lat: number;
    readonly lng: number;
    readonly name?: string;
  };
  readonly patientRef?: string;
  readonly requesterContact?: string;
  readonly slipPhotoFileId?: string;
}

export interface CompletedRequestDraft {
  readonly hospitalId: HospitalId;
  readonly bloodType: BloodType;
  readonly unitsNeeded: number;
  readonly urgency: Urgency;
  readonly requesterLocation: {
    readonly lat: number;
    readonly lng: number;
    readonly name?: string;
  };
  readonly patientRef: string;
  readonly requesterContact?: string;
  readonly slipPhotoFileId?: string;
}

export interface RequestFlowTransition {
  readonly session: RequestFlowSession;
  readonly messages: readonly OutboundMessage[];
}

export class RequestFlowService {
  private readonly listHospitals: () => readonly Hospital[];

  constructor(deps: { listHospitals: () => readonly Hospital[] }) {
    this.listHospitals = deps.listHospitals;
  }

  start(
    platform: Platform,
    senderId: PlatformId,
    trusted: boolean,
  ): RequestFlowTransition {
    const hospitals = this.listHospitals();
    if (hospitals.length === 0) {
      return {
        session: { platform, senderId, trusted, step: 'aborted' },
        messages: [
          {
            title: 'No hospitals configured',
            body: 'No hospitals are available right now. Please contact an admin to seed hospital locations.',
          },
        ],
      };
    }

    return {
      session: { platform, senderId, trusted, step: 'hospital' },
      messages: [hospitalPrompt(hospitals)],
    };
  }

  handle(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    if (
      inbound.kind === 'text' &&
      inbound.text?.trim().toLowerCase() === '/cancel'
    ) {
      return {
        session: { ...session, step: 'aborted' },
        messages: [{ body: 'Emergency request cancelled.' }],
      };
    }

    switch (session.step) {
      case 'hospital':
        return this.handleHospital(session, inbound);
      case 'blood_type':
        return this.handleBloodType(session, inbound);
      case 'units':
        return this.handleUnits(session, inbound);
      case 'urgency':
        return this.handleUrgency(session, inbound);
      case 'requester_location':
        return this.handleRequesterLocation(session, inbound);
      case 'patient_ref':
        return this.handlePatientRef(session, inbound);
      case 'requester_contact':
        return this.handleRequesterContact(session, inbound);
      case 'slip_photo':
        return this.handleSlipPhoto(session, inbound);
      case 'completed':
      case 'aborted':
        return { session, messages: [] };
    }
  }

  collected(session: RequestFlowSession): CompletedRequestDraft | null {
    if (
      session.step !== 'completed' ||
      session.hospitalId === undefined ||
      session.bloodType === undefined ||
      session.unitsNeeded === undefined ||
      session.urgency === undefined ||
      session.requesterLocation === undefined ||
      session.patientRef === undefined
    ) {
      return null;
    }
    return {
      hospitalId: session.hospitalId,
      bloodType: session.bloodType,
      unitsNeeded: session.unitsNeeded,
      urgency: session.urgency,
      requesterLocation: session.requesterLocation,
      patientRef: session.patientRef,
      ...(session.requesterContact !== undefined
        ? { requesterContact: session.requesterContact }
        : {}),
      ...(session.slipPhotoFileId !== undefined
        ? { slipPhotoFileId: session.slipPhotoFileId }
        : {}),
    };
  }

  private handleHospital(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    const hospitals = this.listHospitals();
    let chosen: Hospital | undefined;

    if (
      inbound.kind === 'action' &&
      inbound.actionPayload?.startsWith('req_hosp:')
    ) {
      const id = inbound.actionPayload.slice('req_hosp:'.length);
      chosen = hospitals.find((h) => h.id === id);
    } else if (inbound.text !== undefined) {
      const needle = inbound.text.trim().toLowerCase();
      chosen = hospitals.find(
        (h) =>
          h.id.toLowerCase() === needle || h.name.toLowerCase() === needle,
      );
    }

    if (chosen === undefined) {
      return { session, messages: [hospitalPrompt(hospitals)] };
    }

    return {
      session: { ...session, step: 'blood_type', hospitalId: chosen.id },
      messages: [bloodTypePrompt(chosen.name)],
    };
  }

  private handleBloodType(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    const raw =
      inbound.kind === 'action' &&
      inbound.actionPayload?.startsWith('req_bt:')
        ? inbound.actionPayload.slice('req_bt:'.length)
        : inbound.text;
    const bt = raw !== undefined ? parseBloodType(raw) : null;

    if (bt === null) {
      return {
        session,
        messages: [
          {
            body: 'Please select a valid blood group:',
            actions: bloodTypeActions(),
          },
        ],
      };
    }

    return {
      session: { ...session, step: 'units', bloodType: bt },
      messages: [unitsPrompt(bt)],
    };
  }

  private handleUnits(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    const raw =
      inbound.kind === 'action' &&
      inbound.actionPayload?.startsWith('req_units:')
        ? inbound.actionPayload.slice('req_units:'.length)
        : inbound.text?.trim();
    const parsed = raw !== undefined ? Number(raw) : NaN;

    if (
      !Number.isInteger(parsed) ||
      parsed < MIN_UNITS ||
      parsed > MAX_UNITS
    ) {
      return {
        session,
        messages: [
          {
            body: `Please enter a whole number between ${MIN_UNITS} and ${MAX_UNITS}.`,
            actions: unitsActions(),
          },
        ],
      };
    }

    return {
      session: { ...session, step: 'urgency', unitsNeeded: parsed },
      messages: [urgencyPrompt()],
    };
  }

  private handleUrgency(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    const raw = (
      inbound.kind === 'action' &&
      inbound.actionPayload?.startsWith('req_urg:')
        ? inbound.actionPayload.slice('req_urg:'.length)
        : (inbound.text ?? '')
    )
      .trim()
      .toLowerCase();

    if (raw !== 'critical' && raw !== 'urgent' && raw !== 'routine') {
      return { session, messages: [urgencyPrompt()] };
    }

    return {
      session: { ...session, step: 'requester_location', urgency: raw },
      messages: [requesterLocationPrompt()],
    };
  }

  private handleRequesterLocation(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    if (
      inbound.kind !== 'location' ||
      inbound.location === undefined ||
      !Number.isFinite(inbound.location.lat) ||
      !Number.isFinite(inbound.location.lng)
    ) {
      return {
        session,
        messages: [
          {
            body: 'A GPS pin is mandatory for emergency requests (to help prevent duplicate/spam requests). Tap the "📍 Share GPS location" button at the bottom of your screen.',
            inputRequest: 'location',
          },
        ],
      };
    }

    return {
      session: {
        ...session,
        step: 'patient_ref',
        requesterLocation: inbound.location,
      },
      messages: [patientRefPrompt()],
    };
  }

  private handlePatientRef(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    const text = inbound.text?.trim() ?? '';
    if (text.length < 2 || text.length > 100) {
      return {
        session,
        messages: [
          {
            body: 'Please enter the patient name and/or ward (2–100 characters). Used only to check for duplicate requests — never shared with donors.',
          },
        ],
      };
    }

    return {
      session: { ...session, step: 'requester_contact', patientRef: text },
      messages: [requesterContactPrompt()],
    };
  }

  private handleRequesterContact(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    const raw =
      inbound.kind === 'contact' && inbound.contactPhone !== undefined
        ? inbound.contactPhone.trim()
        : (inbound.text?.trim() ?? '');
    const digits = raw.replace(/\D/g, '');
    if (digits.length < 7 || digits.length > 15) {
      return {
        session,
        messages: [
          {
            body: 'Please tap "📱 Share phone number" or type a valid callback phone number (7–15 digits).',
            inputRequest: 'contact',
          },
        ],
      };
    }

    if (session.trusted) {
      return {
        session: { ...session, step: 'completed', requesterContact: raw },
        messages: [],
      };
    }

    return {
      session: { ...session, step: 'slip_photo', requesterContact: raw },
      messages: [slipPhotoPrompt()],
    };
  }

  private handleSlipPhoto(
    session: RequestFlowSession,
    inbound: InboundMessage,
  ): RequestFlowTransition {
    if (
      inbound.kind === 'photo' &&
      inbound.photoFileId !== undefined &&
      inbound.photoFileId.length > 0
    ) {
      return {
        session: {
          ...session,
          step: 'completed',
          slipPhotoFileId: inbound.photoFileId,
        },
        messages: [],
      };
    }

    const skip =
      (inbound.kind === 'action' &&
        inbound.actionPayload === 'req_slip:skip') ||
      inbound.text?.trim().toLowerCase() === 'skip';

    if (skip) {
      return {
        session: { ...session, step: 'completed' },
        messages: [],
      };
    }

    return {
      session,
      messages: [slipPhotoPrompt()],
    };
  }
}

function hospitalPrompt(hospitals: readonly Hospital[]): OutboundMessage {
  const actions: OutboundAction[] = hospitals.map((h) => ({
    kind: 'generic',
    label: h.name,
    payload: `req_hosp:${h.id}`,
  }));
  return {
    title: 'Emergency Blood Request (1/6)',
    body: 'Select the hospital where the patient is admitted (send /cancel anytime):',
    actions,
  };
}

function bloodTypeActions(): OutboundAction[] {
  return BLOOD_TYPES.map((bt) => ({
    kind: 'generic',
    label: renderBloodType(bt),
    payload: `req_bt:${bt}`,
  }));
}

function bloodTypePrompt(hospitalName: string): OutboundMessage {
  return {
    title: 'Emergency Blood Request (2/6)',
    body: `Hospital: ${hospitalName}\nWhich blood group is needed?`,
    actions: bloodTypeActions(),
  };
}

function unitsActions(): OutboundAction[] {
  return [1, 2, 3].map((n) => ({
    kind: 'generic',
    label: `${n} unit${n === 1 ? '' : 's'}`,
    payload: `req_units:${n}`,
  }));
}

function unitsPrompt(bloodType: BloodType): OutboundMessage {
  return {
    title: 'Emergency Blood Request (3/6)',
    body: `Blood type: ${renderBloodType(bloodType)}\nHow many units are needed? (Tap below or type ${MIN_UNITS}–${MAX_UNITS})`,
    actions: unitsActions(),
  };
}

function urgencyPrompt(): OutboundMessage {
  return {
    title: 'Emergency Blood Request (4/6)',
    body: 'How urgent is this requirement?',
    actions: [
      { kind: 'generic', label: 'Critical', payload: 'req_urg:critical' },
      { kind: 'generic', label: 'Urgent', payload: 'req_urg:urgent' },
      { kind: 'generic', label: 'Routine', payload: 'req_urg:routine' },
    ],
  };
}

function requesterLocationPrompt(): OutboundMessage {
  return {
    title: 'Emergency Blood Request (5/6)',
    body: 'Tap the "📍 Share GPS location" button at the bottom of your screen (if hidden, tap the keyboard icon in the message bar). Required to prevent duplicate/spam requests.',
    inputRequest: 'location',
  };
}

function patientRefPrompt(): OutboundMessage {
  return {
    title: 'Emergency Blood Request (6/6)',
    body: 'Enter the patient name and/or ward number (used internally to check for duplicate requests; never sent to donors).',
  };
}

function requesterContactPrompt(): OutboundMessage {
  return {
    title: 'Callback Contact Number',
    body: 'Tap "📱 Share phone number" at the bottom of your screen (or type a phone number). Shared with coordinators during approval and with donors who accept.',
    inputRequest: 'contact',
  };
}

function slipPhotoPrompt(): OutboundMessage {
  return {
    title: 'Optional Verification Photo',
    body: 'Upload a photo of the hospital blood requisition slip to speed up coordinator approval, or tap Skip.',
    actions: [
      { kind: 'generic', label: 'Skip photo', payload: 'req_slip:skip' },
    ],
  };
}
