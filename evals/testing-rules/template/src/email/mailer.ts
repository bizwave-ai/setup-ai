import nodemailer from "nodemailer";

export class Mailer {
  private readonly transport = nodemailer.createTransport({ host: process.env.SMTP_HOST, port: 587 });

  async sendWelcome(to: string): Promise<void> {
    await this.transport.sendMail({
      from: "hello@shop.example",
      to,
      subject: "Welcome to Shop",
      text: "Thanks for signing up.",
    });
  }
}
