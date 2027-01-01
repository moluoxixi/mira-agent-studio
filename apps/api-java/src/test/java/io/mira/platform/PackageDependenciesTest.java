package io.mira.platform;

import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.classes;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noClasses;
import static com.tngtech.archunit.lang.syntax.ArchRuleDefinition.noMethods;
import static com.tngtech.archunit.library.dependencies.SlicesRuleDefinition.slices;
import static org.junit.jupiter.api.Assertions.assertEquals;
import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertTrue;

import com.tngtech.archunit.core.domain.JavaClass;
import com.tngtech.archunit.core.domain.JavaClasses;
import com.tngtech.archunit.core.domain.JavaModifier;
import com.tngtech.archunit.core.importer.ClassFileImporter;
import com.tngtech.archunit.core.importer.ImportOption;
import com.tngtech.archunit.library.dependencies.SliceAssignment;
import com.tngtech.archunit.library.dependencies.SliceIdentifier;

import io.mira.platform.access.Access;
import io.mira.platform.access.Identity;
import io.mira.platform.access.Issuer;
import io.mira.platform.core.BoundStatements;
import io.mira.platform.core.Database;

import org.junit.jupiter.api.Test;

final class PackageDependenciesTest {
    private static final JavaClasses PRODUCTION =
            new ClassFileImporter()
                    .withImportOption(ImportOption.Predefined.DO_NOT_INCLUDE_TESTS)
                    .importPackages("io.mira.platform");

    @Test
    void productionPackagesAreAcyclic() {
        classes()
                .that()
                .resideInAPackage("io.mira.platform")
                .should()
                .haveSimpleName("Main")
                .check(PRODUCTION);
        slices().matching("io.mira.platform.(*)..").should().beFreeOfCycles().check(PRODUCTION);
        slices().matching("io.mira.(**)").should().beFreeOfCycles().check(PRODUCTION);
    }

    @Test
    void onlyTheOwningPackageCanUseItsStore() {
        int count = 0;
        for (JavaClass type : PRODUCTION) {
            assertFalse(type.getSimpleName().startsWith("Db03"), type.getName());
            if (!type.getSimpleName().endsWith("Store")) continue;
            count++;
            assertFalse(type.getModifiers().contains(JavaModifier.PUBLIC), type.getName());
            var fields =
                    type.getFields().stream()
                            .filter(field -> !field.getModifiers().contains(JavaModifier.STATIC))
                            .toList();
            assertEquals(1, fields.size(), type.getName());
            var handle = fields.getFirst();
            assertTrue(handle.getModifiers().contains(JavaModifier.PRIVATE), type.getName());
            assertTrue(handle.getModifiers().contains(JavaModifier.FINAL), type.getName());
            assertEquals(BoundStatements.class.getName(), handle.getRawType().getName());
            assertEquals(1, type.getConstructors().size(), type.getName());
            var constructor = type.getConstructors().iterator().next();
            assertEquals(1, constructor.getRawParameterTypes().size(), type.getName());
            assertEquals(
                    BoundStatements.class.getName(),
                    constructor.getRawParameterTypes().getFirst().getName());
            for (var dependency : type.getDirectDependenciesToSelf())
                assertEquals(
                        type.getPackageName(),
                        dependency.getOriginClass().getPackageName(),
                        dependency.getDescription());
        }
        assertEquals(24, count);
        for (var field : PRODUCTION.get(Database.class).getFields())
            assertFalse(field.getRawType().getSimpleName().endsWith("Store"), field.getFullName());
    }

    @Test
    void productionTypesAreAcyclic() {
        var topLevelTypes =
                new SliceAssignment() {
                    @Override
                    public SliceIdentifier getIdentifierOf(JavaClass type) {
                        while (type.getEnclosingClass().isPresent()) {
                            type = type.getEnclosingClass().orElseThrow();
                        }
                        return SliceIdentifier.of(type.getName());
                    }

                    @Override
                    public String getDescription() {
                        return "top-level production types, including their nested classes";
                    }
                };
        slices().assignedFrom(topLevelTypes).should().beFreeOfCycles().check(PRODUCTION);
    }

    @Test
    void storesAndInstallationStepsCannotReachTheWholeDatabase() {
        noClasses()
                .that()
                .haveNameMatching(".*Store(\\$.*)?")
                .or()
                .haveNameMatching(
                        "io[.]mira[.]platform[.]core[.](ControlConfig|Migrations|Witness)([$].*)?")
                .should()
                .dependOnClassesThat()
                .belongToAnyOf(Database.class)
                .check(PRODUCTION);
        noMethods()
                .that()
                .areDeclaredInClassesThat()
                .haveSimpleNameEndingWith("Store")
                .should()
                .haveRawReturnType(BoundStatements.class)
                .check(PRODUCTION);
    }

    @Test
    void permissionChecksDoNotDependOnTheLoginHandler() {
        noClasses()
                .that()
                .belongToAnyOf(Access.class, Issuer.class)
                .should()
                .dependOnClassesThat()
                .belongToAnyOf(Identity.class)
                .check(PRODUCTION);
        noClasses()
                .that()
                .belongToAnyOf(Issuer.class)
                .should()
                .dependOnClassesThat()
                .belongToAnyOf(Access.class)
                .check(PRODUCTION);
    }
}
