import { NextResponse } from "next/server";
import { initDatabase } from "@/lib/schema";
import { getDb } from "@/lib/db";
import { isSlotAvailable } from "@/lib/availability";
import { logAppointmentEvent } from "@/lib/appointment-log";
import { sendAppointmentEmails } from "@/lib/mail";

let dbReady = false;

async function ensureDb() {
  if (!dbReady) {
    await initDatabase();
    dbReady = true;
  }
}

export async function POST(request: Request) {
  try {
    await ensureDb();
    const body = await request.json();
    const {
      name,
      email,
      phone,
      subject,
      message,
      appointmentDate,
      appointmentTime,
      durationMinutes,
    } = body;

    const duration = Number(durationMinutes) === 60 ? 60 : 0;

    if (!duration) {
      return NextResponse.json(
        { error: "Consultations are one hour." },
        { status: 400 }
      );
    }

    if (!name || !email || !message) {
      return NextResponse.json(
        { error: "Name, email, and message are required" },
        { status: 400 }
      );
    }

    if (!appointmentDate || !appointmentTime) {
      return NextResponse.json(
        { error: "Please select an appointment date and time" },
        { status: 400 }
      );
    }

    const available = await isSlotAvailable(
      appointmentDate,
      appointmentTime,
      duration
    );
    if (!available) {
      return NextResponse.json(
        { error: "That time slot is no longer available. Please choose another." },
        { status: 409 }
      );
    }

    const sql = getDb();

    const appointment = await sql`
      INSERT INTO appointments (
        client_name, client_email, client_phone, subject, message,
        appointment_date, appointment_time, duration_minutes, status
      ) VALUES (
        ${name}, ${email}, ${phone || null}, ${subject || null}, ${message},
        ${appointmentDate}::date, ${appointmentTime}::time, ${duration}, 'pending'
      )
      RETURNING
        id, client_name, client_email, client_phone, subject, message,
        appointment_date::text, appointment_time::text, duration_minutes,
        status, created_at
    `;

    const created = appointment[0];

    await sql`
      INSERT INTO contact_messages (client_name, client_email, subject, message, appointment_id)
      VALUES (${name}, ${email}, ${subject || null}, ${message}, ${created.id})
    `;

    const mail = await sendAppointmentEmails({
      name,
      email,
      phone,
      subject,
      message,
      appointmentDate,
      appointmentTime,
      durationMinutes: duration,
    });

    await logAppointmentEvent({
      appointmentId: created.id as number,
      action: "created",
      actor: "client",
      details: {
        client_name: name,
        client_email: email,
        client_phone: phone || null,
        subject: subject || null,
        appointment_date: appointmentDate,
        appointment_time: appointmentTime,
        duration_minutes: duration,
        status: "pending",
        email_to_office: mail.office,
        email_to_client: mail.client,
        email_error: mail.error ?? null,
      },
    });

    return NextResponse.json({
      success: true,
      appointment: created,
    });
  } catch (error: unknown) {
    console.error("Appointment booking error:", error);
    const msg = error instanceof Error ? error.message : "";
    if (msg.includes("unique") || msg.includes("duplicate")) {
      return NextResponse.json(
        { error: "That time slot was just booked. Please choose another." },
        { status: 409 }
      );
    }
    return NextResponse.json({ error: "Failed to book appointment" }, { status: 500 });
  }
}
