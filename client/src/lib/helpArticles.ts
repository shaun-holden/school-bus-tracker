// Q370: the Help area's articles, as plain data (no HTML strings). The text
// is DeShaun's approved wording (2026-12-14), copied exactly: a part with
// `bold: true` is a button or screen name and is shown in bold. A3
// (substitute driver) is held out on purpose. Pure, no imports: Node unit
// tests can import it.

export type HelpRole = "admin" | "driver" | "parent";
export type HelpSegment = { text: string; bold?: boolean };
export type HelpBlock =
  | { kind: "p"; parts: HelpSegment[] }
  | { kind: "ol" | "ul"; items: HelpSegment[][] };
export type HelpArticle = { id: string; role: HelpRole; title: string; body: HelpBlock[] };

export const HELP_ARTICLES: readonly HelpArticle[] = [
  { id: "A1", role: "admin", title: "Getting your school set up",
    body: [{"kind":"p","parts":[{"text":"Open the "},{"bold":true,"text":"Getting Started"},{"text":" tab. It lists the steps in order (time zone, homebase, schools, bus, route, route schools, driver, students, a route and bus for each driver, link codes, and an optional test run) and ticks each one off as you finish it. Each step has a "},{"bold":true,"text":"Go"},{"text":" button that takes you to the right tab."}]}] },
  { id: "A2", role: "admin", title: "Making someone a Driver + Admin",
    body: [{"kind":"p","parts":[{"text":"For a person who drives AND manages the school:"}]},{"items":[[{"text":"Open the "},{"bold":true,"text":"Drivers"},{"text":" tab and scroll to "},{"bold":true,"text":"Team Members & Roles"},{"text":"."}],[{"text":"On that person's row, in "},{"bold":true,"text":"Change Role"},{"text":", pick "},{"bold":true,"text":"Driver + Admin"},{"text":"."}],[{"text":"They open the admin dashboard as usual and press "},{"bold":true,"text":"Driver view"},{"text":" to drive (and "},{"bold":true,"text":"Admin view"},{"text":" to come back)."}]],"kind":"ol"},{"kind":"p","parts":[{"text":"Only an Administrator can do this, and you can't change your own role. A Driver + Admin uses one staff seat on your plan. New staff are invited as Driver or Administrator; set Driver + Admin afterwards here."}]}] },
  { id: "A4", role: "admin", title: "Seeing a route's stops",
    body: [{"kind":"p","parts":[{"text":"Open "},{"bold":true,"text":"Routes"},{"text":" and press "},{"bold":true,"text":"Edit"},{"text":" on the route. "},{"bold":true,"text":"Saved stops"},{"text":" lists each stop in order with its address and time."}]},{"kind":"p","parts":[{"text":"Stops you type when you create a route are saved in the order shown. Picking a school fills a stop from that school and adds the school to the route."}]}] },
  { id: "A5", role: "admin", title: "\"No bus assigned\" on a driver who is off duty",
    body: [{"kind":"p","parts":[{"text":"This is normal. When a driver goes off duty the bus is released. The driver picks a bus again at check-in ("},{"bold":true,"text":"Start Route from Homebase"},{"text":")."}]}] },
  { id: "A6", role: "admin", title: "Sending a route alert (for example, no pickup today)",
    body: [{"kind":"p","parts":[{"text":"Open "},{"bold":true,"text":"Notifications"},{"text":" and keep "},{"bold":true,"text":"Parent Alerts"},{"text":" selected. Press "},{"bold":true,"text":"Send Alert"},{"text":", choose a type, and write a title and a message. Pick the route under "},{"bold":true,"text":"Affected Route (optional)"},{"text":"; leaving it on "},{"bold":true,"text":"All routes"},{"text":" sends it to every family in the school. Press "},{"bold":true,"text":"Send Alert"},{"text":". Parents get it in the app and as a push, if your parent portal is on."}]}] },
  { id: "A7", role: "admin", title: "Link codes for families",
    body: [{"kind":"p","parts":[{"text":"On "},{"bold":true,"text":"Students & Schools"},{"text":", press "},{"bold":true,"text":"Link code"},{"text":" on the student's row. In "},{"bold":true,"text":"Parent Linking"},{"text":", press "},{"bold":true,"text":"Generate Code"},{"text":" and copy it. Send each family only its own child's code, privately (never in a group message). If a code leaks, press "},{"bold":true,"text":"Regenerate Code (Revokes Old)"},{"text":"."}]}] },
  { id: "D1", role: "driver", title: "Before your first route",
    body: [{"items":[[{"text":"Set your password from the invite email your school sent you."}],[{"text":"Install School Bus Tracker on your phone and sign in."}],[{"text":"When the app asks, allow "},{"bold":true,"text":"Notifications"},{"text":", and allow "},{"bold":true,"text":"Location"},{"text":" when you start your first route. Without Location, parents can't see the bus."}]],"kind":"ol"}] },
  { id: "D2", role: "driver", title: "Starting a route",
    body: [{"items":[[{"text":"Press "},{"bold":true,"text":"Start Route from Homebase"},{"text":"."}],[{"text":"In "},{"bold":true,"text":"Driver Check-In"},{"text":", pick your own name under "},{"bold":true,"text":"Select Driver Profile"},{"text":", then the route your school gave you, your bus and the gas level, and answer the two cleanliness questions."}],[{"text":"Press "},{"bold":true,"text":"Complete Check-In & Go On Duty"},{"text":". Your stops and students appear."}]],"kind":"ol"},{"kind":"p","parts":[{"text":"If the route you pick belongs to another driver, the app asks before you take it over. Press "},{"bold":true,"text":"Take over route"},{"text":" only if your school asked you to cover it; otherwise press "},{"bold":true,"text":"Cancel"},{"text":" and pick your own route."}]}] },
  { id: "D3", role: "driver", title: "During the route",
    body: [{"items":[[{"bold":true,"text":"Students"},{"text":" tab: tap a student's card or press "},{"bold":true,"text":"Present"},{"text":" when they board (parents are told). Press "},{"bold":true,"text":"Absent"},{"text":" if they don't ride (parents aren't sent an alert). Press "},{"bold":true,"text":"Off the bus"},{"text":" when you drop them off (parents are told)."}],[{"bold":true,"text":"Routes"},{"text":" tab: press "},{"bold":true,"text":"Mark Arrival"},{"text":" and "},{"bold":true,"text":"Mark Departure"},{"text":" at each school (parents of that school's children are told). For each stop press "},{"bold":true,"text":"Arrived"},{"text":" (parents whose child uses that stop are told); the stop then leaves the list. "},{"bold":true,"text":"Navigate"},{"text":" opens maps."}]],"kind":"ul"}] },
  { id: "D4", role: "driver", title: "Ending your shift",
    body: [{"kind":"p","parts":[{"text":"Press "},{"bold":true,"text":"Arrived at Homebase"},{"text":", then "},{"bold":true,"text":"End Shift"},{"text":". The "},{"bold":true,"text":"Shift Complete"},{"text":" box shows your shift times and counts once your app has the next store update."}]}] },
  { id: "D5", role: "driver", title: "The app says \"No bus assigned\"",
    body: [{"kind":"p","parts":[{"text":"That's normal while you're off duty. You pick your bus at check-in ("},{"bold":true,"text":"Start Route from Homebase"},{"text":")."}]}] },
  { id: "P1", role: "parent", title: "Linking to your child",
    body: [{"kind":"p","parts":[{"text":"Your school sends you a link code for your child (it looks like TNT-XXXXXXXX). Sign in to the app. In "},{"bold":true,"text":"Link to Your Child"},{"text":", enter the code under "},{"bold":true,"text":"Link Code"},{"text":" and press "},{"bold":true,"text":"Link Account"},{"text":". Each child has its own code."}]}] },
  { id: "P2", role: "parent", title: "Notifications you'll get",
    body: [{"kind":"p","parts":[{"text":"When your child boards, when the bus arrives at and leaves school, when your child is dropped off, and when the bus arrives at your child's stop (if your child has a stop set). Your school may also send route alerts, for example a no-pickup day. Allow notifications when the app asks. If your child won't ride, you can report it under "},{"bold":true,"text":"Quick Actions"},{"text":"."}]}] },
  { id: "P3", role: "parent", title: "Seeing the bus",
    body: [{"kind":"p","parts":[{"bold":true,"text":"Live Bus Tracking"},{"text":" shows the bus while the driver is on duty with a bus. Otherwise it shows \"No bus assigned\"."}]}] },
  { id: "P4", role: "parent", title: "Messaging the driver",
    body: [{"kind":"p","parts":[{"text":"Scroll to "},{"bold":true,"text":"Messages"},{"text":", press "},{"bold":true,"text":"New Message"},{"text":" and pick your child's driver. Messaging is on only if your school has the parent portal turned on."}]}] },
];

// A role's articles, in file order.
export function articlesFor(role: HelpRole): HelpArticle[] {
  return HELP_ARTICLES.filter((a) => a.role === role);
}
