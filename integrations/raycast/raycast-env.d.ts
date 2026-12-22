/// <reference types="@raycast/api">

/* 🚧 🚧 🚧
 * This file is auto-generated from the extension's manifest.
 * Do not modify manually. Instead, update the `package.json` file.
 * 🚧 🚧 🚧 */

/* eslint-disable @typescript-eslint/ban-types */

type ExtensionPreferences = {
  /** Instance URL - The base address of your IsItDown UI edition, without a trailing slash. */
  "url": string,
  /** API Token - Only needed when the instance sets API_TOKEN. Sent as a bearer token; read-only. */
  "token"?: string
}

/** Preferences accessible in all the extension's commands */
declare type Preferences = ExtensionPreferences

declare namespace Preferences {
  /** Preferences accessible in the `status` command */
  export type Status = ExtensionPreferences & {}
  /** Preferences accessible in the `menu-bar` command */
  export type MenuBar = ExtensionPreferences & {}
}

declare namespace Arguments {
  /** Arguments passed to the `status` command */
  export type Status = {}
  /** Arguments passed to the `menu-bar` command */
  export type MenuBar = {}
}

