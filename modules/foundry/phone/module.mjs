import { createPhones } from "./phones.mjs";
import { createSignIn } from "./sign-in.mjs";

export default {
  title: "Phone sheet",
  play: "phone.js",
  start: () => ({
    attach(server, web) {
      createPhones(server, web);
      createSignIn(server, web);
    }
  })
};
