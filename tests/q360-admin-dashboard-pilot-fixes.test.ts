import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';

// Q360 + Q362 + Q247 + Q358: admin dashboard fixes from the pilot setup.
// No React test harness (no jsdom), so these scan the source; each check is
// anchored to a marker in client/src/pages/admin-dashboard.tsx.
const ADMIN = readFileSync(new URL('../client/src/pages/admin-dashboard.tsx', import.meta.url), 'utf8');

// The source from `start` up to (not including) the first `end` after it.
function between(start: string, end: string): string {
  const a = ADMIN.indexOf(start);
  expect(a, `no ${start}`).toBeGreaterThan(-1);
  const b = ADMIN.indexOf(end, a + start.length);
  expect(b, `no ${end} after ${start}`).toBeGreaterThan(a);
  return ADMIN.slice(a, b);
}

describe('Q360 Stop picker in the student dialogs', () => {
  it('both dialogs have a Stop select bound to stopId, fed by the chosen route\'s stops query; both saves send stopId (red if stopId is dropped from the Add Student save body)', () => {
    // The schema and both forms know stopId.
    expect(between('const studentSchema = z.object({', '});')).toMatch(/stopId: z\.string\(\)\.optional\(\)/);

    // One stops query per dialog, keyed on that dialog's chosen route.
    expect(ADMIN).toMatch(/const addStudentRouteId = studentForm\.watch\("routeId"\)/);
    expect(ADMIN).toMatch(/const editStudentRouteId = editStudentForm\.watch\("routeId"\)/);
    expect(ADMIN).toMatch(/queryKey: \["\/api\/routes", addStudentRouteId, "stops"\]/);
    expect(ADMIN).toMatch(/queryKey: \["\/api\/routes", editStudentRouteId, "stops"\]/);

    const addDialog = between('<DialogTitle>Add New Student</DialogTitle>', '{/* Edit Student Dialog */}');
    const addStop = addDialog.slice(addDialog.indexOf('name="stopId"'));
    expect(addDialog).toContain('control={studentForm.control}\n                name="stopId"');
    expect(addStop).toMatch(/disabled=\{!addStudentRouteChosen\}/);
    expect(addStop).toMatch(/<SelectItem value="none">No stop<\/SelectItem>/);
    expect(addStop).toMatch(/addStudentRouteStops\.map/);
    // Changing the route clears the stop.
    expect(addDialog).toMatch(/studentForm\.setValue\("stopId", ""\)/);

    const editDialog = between('<DialogTitle>Edit Student</DialogTitle>', '{/* Q180: Active switch');
    const editStop = editDialog.slice(editDialog.indexOf('name="stopId"'));
    expect(editDialog).toContain('control={editStudentForm.control}\n                name="stopId"');
    expect(editStop).toMatch(/disabled=\{!editStudentRouteChosen\}/);
    expect(editStop).toMatch(/<SelectItem value="none">No stop<\/SelectItem>/);
    expect(editStop).toMatch(/editStudentRouteStops\.map/);
    expect(editDialog).toMatch(/editStudentForm\.setValue\("stopId", ""\)/);

    // Save bodies: "none" / "" / no route → null.
    const createBody = between('const createStudentMutation = useMutation({', 'return await apiRequest("/api/students", "POST", processedData);');
    expect(createBody).toMatch(/const stopId = !routeId \|\| data\.stopId === "none" \|\| !data\.stopId \? null : data\.stopId;/);
    expect(createBody).toMatch(/const processedData = \{[^}]*stopId: stopId,[^}]*\}/);
    const editBody = between('const editStudentMutation = useMutation({', 'return await apiRequest(`/api/students/${id}`, "PUT", processedData);');
    expect(editBody).toMatch(/const stopId = !routeId \|\| updateData\.stopId === "none" \|\| !updateData\.stopId \? null : updateData\.stopId;/);
    expect(editBody).toMatch(/const processedData = \{[^}]*stopId: stopId,[^}]*\}/);

    // Opening Edit loads the stored stop.
    expect(between('const handleEditStudent = (student: any) => {', 'setIsEditStudentDialogOpen(true);')).toMatch(/stopId: student\.stopId \|\| "",/);
  });
});

describe('Q362 a stop filled from a school links the school to the new route', () => {
  it('Quick Fill remembers the school; route create links each distinct school once via /schools/, a failure only toasts (red if the school-link call after route create is removed)', () => {
    expect(ADMIN).toMatch(/i === index \? \{ \.\.\.s, name: school\.name, address: school\.address \|\| '', schoolId: school\.id \} : s/);

    const create = between('const createRouteMutation = useMutation({', '// Route edit mutation');
    // Q368: the school ids now come from the kept (non-blank) stop rows.
    expect(create).toMatch(/const stopSchoolIds = Array\.from\(new Set\(keptStops\.map\(\(s\) => s\.schoolId\)/);
    const postAt = create.indexOf('apiRequest("/api/routes", "POST", routeData)');
    const linkAt = create.indexOf('apiRequest(`/api/routes/${route.id}/schools/${schoolId}`, "POST", {})');
    expect(postAt).toBeGreaterThan(-1);
    expect(linkAt, 'the school link runs after the route is created').toBeGreaterThan(postAt);
    expect(create).toMatch(/if \(linkedIds\.has\(schoolId\)\) continue;/);
    // Q368 (I1): one failure toast now names what failed (stops and / or schools).
    expect(create).toContain('if (schoolLinkFailed) failed.push("some schools");');
    expect(create).toContain("Open Edit Route to check its stops and schools.");
  });
});

describe('Q247 adding or editing a school stays on the same tab', () => {
  it('no setActiveTab("routes") in the add-school or edit-school success path and no "Switched to Routes tab" text (red if setActiveTab("routes") comes back)', () => {
    const add = between('const createSchoolMutation = useMutation({', 'onError:');
    expect(add).not.toMatch(/setActiveTab\(/);
    expect(add).toMatch(/description: "School added successfully\.",/);
    // The add-from-route-context branch is unchanged.
    expect(add).toMatch(/description: "School created and added to route successfully\.",/);
    const edit = between('const editSchoolMutation = useMutation({', 'onError:');
    expect(edit).not.toMatch(/setActiveTab\(/);
    expect(edit).toMatch(/description: "School updated successfully\."/);
    expect(ADMIN).not.toMatch(/Switched to Routes tab/);
  });
});

describe('Q358 tab label', () => {
  it('the students tab trigger reads "Students & Schools" and its value is still "students" (red if it is renamed back to "Students")', () => {
    expect(ADMIN).toContain('<TabsTrigger value="students">Students & Schools</TabsTrigger>');
    expect(ADMIN).toContain('<TabsContent value="students">');
  });
});
