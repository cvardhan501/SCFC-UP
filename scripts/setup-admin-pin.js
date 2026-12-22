#!/usr/bin/env node
/**
 * One-time secure CLI setup script for SCFC StudentOS Admin 4-digit PIN.
 *
 * Usage:
 *   node scripts/setup-admin-pin.js
 *   node scripts/setup-admin-pin.js --reset   (rotates PIN and invalidates prior sessions)
 *
 * Security:
 * - Never hardcodes any initial PIN in source code.
 * - Masks interactive PIN input in terminal when run interactively.
 * - Stores only a salted bcrypt hash (cost 12) in MongoDB (AdminConfig).
 */

require('dotenv').config();
const readline = require('readline');
const mongoose = require('mongoose');
const connectDB = require('../lib/mongodb');
const AdminConfig = require('../models/AdminConfig');
const { validatePinFormat, hashAdminPin } = require('../lib/admin-auth');

function promptHidden(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({
      input: process.stdin,
      output: process.stdout
    });

    if (process.stdin.isTTY && typeof rl._writeToOutput === 'function') {
      const origWrite = rl._writeToOutput.bind(rl);
      rl.stdoutMuted = false;
      rl._writeToOutput = function (str) {
        if (rl.stdoutMuted) {
          if (str.includes('\n') || str.includes('\r')) origWrite('\n');
          else origWrite('*');
        } else {
          origWrite(str);
        }
      };
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer.trim());
      });
      rl.stdoutMuted = true;
    } else {
      rl.question(question, (answer) => {
        rl.close();
        resolve(answer.trim());
      });
    }
  });
}

async function main() {
  const args = process.argv.slice(2);
  const allowReset = args.includes('--reset');

  try {
    await connectDB();

    const existing = await AdminConfig.findOne({ configKey: 'primary' }).select('+pinHash');
    if (existing && !allowReset) {
      console.error('❌ Admin PIN is already configured.');
      console.error('   To change it from the UI, unlock /admin and use "Change PIN".');
      console.error('   To force-rotate from the server CLI, re-run with: node scripts/setup-admin-pin.js --reset');
      process.exitCode = 1;
      return;
    }

    let pin = process.env.ADMIN_INITIAL_PIN ? String(process.env.ADMIN_INITIAL_PIN).trim() : '';
    let confirmPin = pin;

    if (!pin) {
      pin = await promptHidden('Enter new 4-digit Admin PIN: ');
      confirmPin = await promptHidden('Confirm 4-digit Admin PIN: ');
    }

    if (!validatePinFormat(pin)) {
      console.error('❌ Invalid PIN format. Admin PIN must be exactly 4 numeric digits (0-9).');
      process.exitCode = 1;
      return;
    }

    if (pin !== confirmPin) {
      console.error('❌ PINs do not match.');
      process.exitCode = 1;
      return;
    }

    const pinHash = await hashAdminPin(pin);
    const now = new Date();

    if (existing) {
      existing.pinHash = pinHash;
      existing.pinUpdatedAt = now;
      existing.sessionVersion = Number(existing.sessionVersion || 1) + 1;
      existing.failedAttempts = 0;
      existing.lockUntil = null;
      existing.revokedSessions = [];
      await existing.save();
      console.log('✅ Admin PIN rotated successfully. All previous admin sessions invalidated.');
    } else {
      await AdminConfig.create({
        configKey: 'primary',
        adminName: 'Administrator',
        pinHash,
        pinSetAt: now,
        pinUpdatedAt: now,
        trackingStartedAt: now,
        sessionVersion: 1
      });
      console.log('✅ Admin PIN configured securely. You can now unlock /admin.');
    }
  } catch (err) {
    console.error('❌ Failed to configure Admin PIN:', err.message || err);
    process.exitCode = 1;
  } finally {
    try {
      await mongoose.disconnect();
    } catch (_) {}
  }
}

main();
