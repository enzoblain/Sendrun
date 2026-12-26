/**
 * One process for all these tests: they share the recorded answers, and
 * recording them again goes through the parts in this order. An address paid in
 * one part is used in a later one.
 */
import "./client/accepted.ts";
import "./client/refused.ts";
import "./client/unchecked.ts";
import "./client/received.ts";
import "./client/life.ts";
import "./client/signing.ts";
import "./client/reading.ts";
