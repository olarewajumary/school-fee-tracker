import type { Role } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { prisma } from "../db/client";
import type { AuthUser } from "../middleware/authenticate";
import { classScope, studentScope } from "./access-scope";

const sortedIds = (rows: { id: string }[]) => rows.map((row) => row.id).sort();

async function usersWithRole(role: Role): Promise<AuthUser[]> {
  const users = await prisma.user.findMany({ where: { role }, select: { id: true } });
  return users.map((user) => ({ id: user.id, role }));
}

function studentsVisibleTo(user: AuthUser) {
  return prisma.student.findMany({
    where: studentScope(user),
    select: { id: true, parentId: true },
  });
}

function classesVisibleTo(user: AuthUser) {
  return prisma.schoolClass.findMany({ where: classScope(user), select: { id: true } });
}

// A role the app does not know about, built the way a bug or a tampered token could produce it.
const UNKNOWN_ROLE_USER = { id: randomUUID(), role: "SUPERUSER" } as unknown as AuthUser;

describe("studentScope", () => {
  it("lets an admin see every student", async () => {
    const [admin] = await usersWithRole("ADMIN");
    const total = await prisma.student.count();

    const visible = await studentsVisibleTo(admin as AuthUser);

    expect(total).toBeGreaterThan(0);
    expect(visible).toHaveLength(total);
  });

  it("lets a teacher see exactly the students in their own classes", async () => {
    const teachers = await usersWithRole("TEACHER");
    const sizes: number[] = [];

    for (const teacher of teachers) {
      const ownClasses = await prisma.schoolClass.findMany({
        where: { teacherId: teacher.id },
        select: { id: true },
      });
      // Worked out a different way (by class id), so the test is not just repeating the rule.
      const expected = await prisma.student.findMany({
        where: { classId: { in: ownClasses.map((c) => c.id) } },
        select: { id: true },
      });

      const visible = await studentsVisibleTo(teacher);

      expect(sortedIds(visible)).toEqual(sortedIds(expected));
      sizes.push(visible.length);
    }

    // Guards against a vacuous pass: at least one seeded teacher really has students.
    expect(sizes.some((size) => size > 0)).toBe(true);
  });

  it("never shows the same student to two different teachers", async () => {
    const teachers = await usersWithRole("TEACHER");
    const allVisible: string[] = [];

    for (const teacher of teachers) {
      allVisible.push(...(await studentsVisibleTo(teacher)).map((s) => s.id));
    }

    expect(new Set(allVisible).size).toBe(allVisible.length);
  });

  it("splits all students cleanly: each is visible to their class's teacher, or to nobody if the class has none", async () => {
    const teachers = await usersWithRole("TEACHER");
    let seenByTeachers = 0;

    for (const teacher of teachers) {
      seenByTeachers += (await studentsVisibleTo(teacher)).length;
    }
    const inClassesWithoutTeacher = await prisma.student.count({
      where: { schoolClass: { teacherId: null } },
    });

    expect(seenByTeachers + inClassesWithoutTeacher).toBe(await prisma.student.count());
  });

  it("lets a parent see only their own children", async () => {
    const parents = await usersWithRole("PARENT");
    const sizes: number[] = [];

    for (const parent of parents) {
      const expected = await prisma.student.findMany({
        where: { parentId: parent.id },
        select: { id: true },
      });

      const visible = await studentsVisibleTo(parent);

      expect(sortedIds(visible)).toEqual(sortedIds(expected));
      expect(visible.every((student) => student.parentId === parent.id)).toBe(true);
      sizes.push(visible.length);
    }

    expect(sizes.some((size) => size > 0)).toBe(true);
  });

  it("splits all students cleanly between parents: no child is visible to the wrong parent", async () => {
    const parents = await usersWithRole("PARENT");
    let seenByParents = 0;

    for (const parent of parents) {
      seenByParents += (await studentsVisibleTo(parent)).length;
    }
    const withoutParent = await prisma.student.count({ where: { parentId: null } });

    expect(seenByParents + withoutParent).toBe(await prisma.student.count());
  });

  it("shows a parent with no children nothing, not everything", async () => {
    const newParent: AuthUser = { id: randomUUID(), role: "PARENT" };

    expect(await studentsVisibleTo(newParent)).toEqual([]);
  });

  it("fails closed for an unknown role: no students at all", async () => {
    expect(await studentsVisibleTo(UNKNOWN_ROLE_USER)).toEqual([]);
  });
});

describe("classScope", () => {
  it("lets an admin see every class", async () => {
    const [admin] = await usersWithRole("ADMIN");

    const visible = await classesVisibleTo(admin as AuthUser);

    expect(visible.length).toBeGreaterThan(0);
    expect(visible).toHaveLength(await prisma.schoolClass.count());
  });

  it("lets a teacher see exactly the classes they teach", async () => {
    const teachers = await usersWithRole("TEACHER");

    for (const teacher of teachers) {
      const expected = await prisma.schoolClass.findMany({
        where: { teacherId: teacher.id },
        select: { id: true },
      });

      expect(sortedIds(await classesVisibleTo(teacher))).toEqual(sortedIds(expected));
    }
  });

  it("lets a parent see only the classes their own children are in", async () => {
    const parents = await usersWithRole("PARENT");
    const sizes: number[] = [];

    for (const parent of parents) {
      const children = await prisma.student.findMany({
        where: { parentId: parent.id },
        select: { classId: true },
      });
      const expectedIds = [...new Set(children.map((child) => child.classId))].sort();

      const visible = await classesVisibleTo(parent);

      expect(sortedIds(visible)).toEqual(expectedIds);
      sizes.push(visible.length);
    }

    expect(sizes.some((size) => size > 0)).toBe(true);
  });

  it("shows a parent with no children no classes", async () => {
    const newParent: AuthUser = { id: randomUUID(), role: "PARENT" };

    expect(await classesVisibleTo(newParent)).toEqual([]);
  });

  it("fails closed for an unknown role: no classes at all", async () => {
    expect(await classesVisibleTo(UNKNOWN_ROLE_USER)).toEqual([]);
  });
});
