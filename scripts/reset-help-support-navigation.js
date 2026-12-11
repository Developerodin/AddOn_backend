/**
 * One-off: set Help & Support navigation to false for all users (opt-in module).
 * Re-enable per user from Users → Navigation Permissions.
 *
 * Usage: node scripts/reset-help-support-navigation.js
 */
import config from '../src/config/config.js';
import { connectMongooseForScript } from './lib/mongoScriptConnect.js';
import mongoose from 'mongoose';

async function main() {
  const redacted = await connectMongooseForScript(config);
  const db = mongoose.connection.db;
  const users = db.collection('users');

  console.log('Connected:', redacted);
  console.log('Database:', db.databaseName);

  const beforeOn = await users.countDocuments({ 'navigation.Help & Support': true });
  const total = await users.countDocuments({});
  console.log(`Users with Help & Support on: ${beforeOn} of ${total}`);

  const result = await users.updateMany(
    {},
    { $set: { 'navigation.Help & Support': false } }
  );

  const afterOn = await users.countDocuments({ 'navigation.Help & Support': true });
  console.log(
    `Matched ${result.matchedCount ?? result.n ?? 0}, updated ${result.modifiedCount ?? result.nModified ?? 0}.`
  );
  console.log(`Users with Help & Support still on: ${afterOn}`);

  await mongoose.disconnect();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
